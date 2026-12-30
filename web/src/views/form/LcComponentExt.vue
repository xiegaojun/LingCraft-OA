<script setup lang="ts">
import { computed, inject } from 'vue';
import { PICKER_CARRY_SOURCE_OPTIONS } from './form-schema';

/**
 * 组件页签「LingCraft 扩展」面板：挂在官方右侧属性面板末尾，直接编辑当前激活规则的服务端契约扩展键：
 * - props.lcHidden：隐藏字段（唯一隐藏入口；运行时不渲染/不校验/不入参，不删除列与历史数据）
 * - props.lcComputed：计算公式（安全表达式）
 * - props.carryOver：弹窗选择器的带出字段映射（源字段 → 目标字段）
 */
interface ActiveRule {
  type?: string;
  field?: string;
  props?: Record<string, unknown>;
}

interface DesignerVm {
  setupState?: {
    activeRule?: ActiveRule | null;
  };
}

interface CarryRow {
  source: string;
  target: string;
}

const designer = inject<DesignerVm>('designer', {});
const rule = computed<ActiveRule | null>(() => designer?.setupState?.activeRule ?? null);
const isField = computed(() => typeof rule.value?.field === 'string' && rule.value?.field !== '');
const pickerType = computed<'userPicker' | 'deptPicker' | 'rolePicker' | ''>(() => {
  const type = rule.value?.type;
  if (type === 'lcUserPicker') return 'userPicker';
  if (type === 'lcDeptPicker') return 'deptPicker';
  if (type === 'lcRolePicker') return 'rolePicker';
  return '';
});

function ensureProps(): Record<string, unknown> {
  if (!rule.value) {
    return {};
  }
  if (!rule.value.props) {
    rule.value.props = {};
  }
  return rule.value.props;
}

const lcHidden = computed<boolean>({
  get: () => rule.value?.props?.lcHidden === true,
  set: (value: boolean) => {
    const props = ensureProps();
    if (value) props.lcHidden = true;
    else delete props.lcHidden;
  },
});

const lcComputed = computed<string>({
  get: () => (typeof rule.value?.props?.lcComputed === 'string' ? rule.value.props.lcComputed : ''),
  set: (value: string) => {
    const props = ensureProps();
    if (value.trim() !== '') props.lcComputed = value.trim();
    else delete props.lcComputed;
  },
});

const carryRows = computed<CarryRow[]>(() => {
  const raw = rule.value?.props?.carryOver;
  if (!Array.isArray(raw)) return [];
  return raw as CarryRow[];
});

const sourceOptions = computed(() => (pickerType.value ? PICKER_CARRY_SOURCE_OPTIONS[pickerType.value] : []));

function updateCarryRows(rows: CarryRow[]): void {
  const props = ensureProps();
  if (rows.length > 0) props.carryOver = rows.map((row) => ({ source: row.source, target: row.target }));
  else delete props.carryOver;
}

function addCarryRow(): void {
  const rows = carryRows.value.map((row) => ({ ...row }));
  const first = sourceOptions.value[0]?.value ?? '';
  rows.push({ source: first, target: '' });
  updateCarryRows(rows);
}

function removeCarryRow(index: number): void {
  const rows = carryRows.value.map((row) => ({ ...row }));
  rows.splice(index, 1);
  updateCarryRows(rows);
}

function updateCarryRow(index: number, patch: Partial<CarryRow>): void {
  const rows = carryRows.value.map((row) => ({ ...row }));
  if (!rows[index]) return;
  rows[index] = { ...rows[index], ...patch };
  updateCarryRows(rows);
}
</script>

<template>
  <div v-if="rule && isField" class="lc-component-ext" data-testid="lc-component-ext">
    <div class="lc-component-ext-title">LingCraft 扩展</div>
    <div class="lc-component-ext-row">
      <span class="lc-component-ext-label">隐藏字段</span>
      <el-switch v-model="lcHidden" size="small" data-testid="lc-ext-hidden" />
    </div>
    <div class="lc-component-ext-row">
      <span class="lc-component-ext-label">计算公式</span>
      <el-input
        v-model="lcComputed"
        size="small"
        placeholder="选填，如 ROUND(amount*1.1,2)"
        data-testid="lc-ext-computed"
      />
    </div>
    <template v-if="pickerType">
      <div class="lc-component-ext-title lc-component-ext-subtitle">带出字段</div>
      <p v-if="carryRows.length === 0" class="lc-component-ext-hint">未配置带出映射</p>
      <div
        v-for="(row, index) in carryRows"
        :key="index"
        class="lc-component-ext-carry"
        :data-testid="`lc-ext-carry-row-${index}`"
      >
        <el-select
          :model-value="row.source"
          size="small"
          class="lc-component-ext-source"
          @change="updateCarryRow(index, { source: String($event ?? '') })"
        >
          <el-option v-for="option in sourceOptions" :key="option.value" :label="option.label" :value="option.value" />
        </el-select>
        <el-input
          :model-value="row.target"
          size="small"
          placeholder="目标字段列名"
          @update:model-value="updateCarryRow(index, { target: $event })"
        />
        <el-button size="small" link type="danger" @click="removeCarryRow(index)">移除</el-button>
      </div>
      <el-button size="small" data-testid="lc-ext-carry-add" @click="addCarryRow">添加带出映射</el-button>
    </template>
  </div>
</template>

<style scoped>
.lc-component-ext {
  margin-top: 12px;
  padding-top: 8px;
  border-top: 1px solid var(--lc-border);
}

.lc-component-ext-title {
  margin-bottom: 8px;
  font-size: 13px;
  font-weight: 600;
  color: var(--lc-text);
}

.lc-component-ext-subtitle {
  margin-top: 12px;
}

.lc-component-ext-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 8px;
}

.lc-component-ext-label {
  flex: none;
  font-size: 12px;
  color: var(--lc-text-2);
}

.lc-component-ext-hint {
  margin: 0 0 6px;
  font-size: 12px;
  color: var(--lc-text-muted);
}

.lc-component-ext-carry {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 6px;
}

.lc-component-ext-source {
  width: 110px;
  flex: none;
}
</style>
