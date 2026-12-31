<script setup lang="ts">
import { ref, watch } from 'vue';
import { OfficeBuilding, Search, User, UserFilled, WarningFilled } from '@element-plus/icons-vue';

/**
 * 统一全局选择弹窗共壳（票 #77，外观事实来源 docs/design/v5-samples/picker.html）：
 * 960px 弹窗，五区结构「标题栏 - 搜索区 - 已选区 - 内容区 - 取消/确定」，用户/角色/部门三模式共用。
 * 搜索区：关键字输入（input 事件供调用方防抖）+ 搜索按钮/回车（search 事件立即应用）+ 重置（reset 事件）；
 * 已选区：计数摘要 + 可单删标签（el-tag closable，停用项 is-warn 警示）+ 清空；
 * 内容区/分页区/工具栏右侧/额外横幅均由插槽注入；底部左侧反馈文案 + 取消/确定。
 */
export interface PickerSelectedItem {
  id: number;
  name: string;
  /** 停用账号等需要警示的已选项 */
  warn?: boolean;
}

const props = withDefaults(
  defineProps<{
    modelValue: boolean;
    title: string;
    subtitle?: string;
    mode: 'user' | 'role' | 'dept';
    multiple?: boolean;
    testid?: string;
    selectedItems?: PickerSelectedItem[];
    unit?: string;
    noun?: string;
    feedback?: string;
    feedbackAlert?: boolean;
    confirmLoading?: boolean;
    searchPlaceholder?: string;
  }>(),
  {
    subtitle: '',
    multiple: false,
    testid: 'picker',
    selectedItems: () => [],
    unit: '人',
    noun: '用户',
    feedback: '',
    feedbackAlert: false,
    confirmLoading: false,
    searchPlaceholder: '输入关键字搜索',
  },
);

const emit = defineEmits<{
  (e: 'update:modelValue', visible: boolean): void;
  (e: 'input', value: string): void;
  (e: 'search', value: string): void;
  (e: 'reset'): void;
  (e: 'remove-selected', id: number): void;
  (e: 'clear-selected'): void;
  (e: 'confirm'): void;
}>();

const keyword = ref('');

const modeIcon = props.mode === 'role' ? UserFilled : props.mode === 'dept' ? OfficeBuilding : User;

watch(
  () => props.modelValue,
  (visible) => {
    if (visible) {
      keyword.value = '';
    }
  },
);

function applySearch(): void {
  emit('search', keyword.value.trim());
}

function handleReset(): void {
  keyword.value = '';
  emit('reset');
}

function close(): void {
  emit('update:modelValue', false);
}
</script>

<template>
  <el-dialog
    :model-value="modelValue"
    width="960px"
    top="6vh"
    modal-class="picker-shell-modal"
    append-to-body
    destroy-on-close
    :show-close="false"
    :close-on-click-modal="false"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <div class="picker-shell" :data-testid="`${testid}-dialog`">
      <div class="pd-header">
        <div class="pd-title-side">
          <span class="pd-mode-icon" :class="`is-${mode}`">
            <el-icon :size="17"><component :is="modeIcon" /></el-icon>
          </span>
          <div class="pd-title-text">
            <div class="pd-title-line">
              <h3 class="pd-title">{{ title }}</h3>
              <span class="pd-badge" :class="mode === 'role' ? 'is-violet' : multiple ? 'is-brand' : 'is-info'">
                {{ multiple ? '多选' : '单选' }}
              </span>
            </div>
            <div v-if="subtitle" class="pd-subtitle">{{ subtitle }}</div>
          </div>
        </div>
        <button type="button" class="pd-close" aria-label="关闭选择弹窗" @click="close">×</button>
      </div>

      <div class="pd-body">
        <div class="pd-toolbar">
          <div class="pd-search-box">
            <el-icon class="pd-search-icon"><Search /></el-icon>
            <input
              v-model="keyword"
              type="text"
              class="pd-search-input"
              :placeholder="searchPlaceholder"
              aria-label="关键字搜索"
              autocomplete="off"
              :data-testid="`${testid}-search`"
              @input="emit('input', keyword)"
              @keydown.enter.prevent="applySearch"
            />
          </div>
          <el-button type="primary" :data-testid="`${testid}-search-btn`" @click="applySearch">搜索</el-button>
          <el-button :data-testid="`${testid}-reset-btn`" @click="handleReset">重置</el-button>
          <div class="pd-toolbar-meta"><slot name="toolbar-meta" /></div>
        </div>

        <div class="picker-selected" :data-testid="`${testid}-selected`">
          <div class="ps-head">
            <span class="ps-summary">
              已选 <span class="ps-count" :data-testid="`${testid}-selected-count`">{{ selectedItems.length }}</span>
              {{ unit }}，点击 × 可移除
            </span>
            <el-button
              link
              size="small"
              class="ps-clear"
              :data-testid="`${testid}-clear`"
              @click="emit('clear-selected')"
            >
              清空
            </el-button>
          </div>
          <div class="ps-tags">
            <el-tag
              v-for="item in selectedItems"
              :key="item.id"
              size="small"
              closable
              :disable-transitions="true"
              class="picker-selected-tag"
              :class="{ 'is-warn': item.warn }"
              :title="item.warn ? '停用账号：保留可选但明确警示' : item.name"
              :data-testid="`${testid}-selected-tag-${item.id}`"
              @close="emit('remove-selected', item.id)"
              @click.stop
            >
              <el-icon v-if="item.warn" class="sel-warn-icon"><WarningFilled /></el-icon>
              {{ item.name }}<template v-if="item.warn">（已停用）</template>
            </el-tag>
            <div v-if="selectedItems.length === 0" class="sel-empty">
              暂未选择{{ noun }}，勾选下方{{ mode === 'dept' ? '部门树节点' : '列表项' }}后会显示在这里
            </div>
          </div>
        </div>

        <slot name="extra" />
        <div class="pd-content"><slot /></div>
        <div v-if="$slots.pagination" class="pd-pagination"><slot name="pagination" /></div>
      </div>

      <div class="pd-footer">
        <span class="pd-feedback" :class="{ 'is-alert': feedbackAlert }" :data-testid="`${testid}-feedback`">
          {{ feedback || `已选 ${selectedItems.length} ${unit}` }}
        </span>
        <div class="pd-actions">
          <el-button :data-testid="`${testid}-cancel`" @click="close">取消</el-button>
          <el-button
            type="primary"
            :loading="confirmLoading"
            :data-testid="`${testid}-confirm`"
            @click="emit('confirm')"
          >
            确定
          </el-button>
        </div>
      </div>
    </div>
  </el-dialog>
</template>

<style scoped>
.picker-shell {
  background: var(--lc-surface);
  color: var(--lc-text);
}

.pd-header {
  min-height: 56px;
  padding: 10px 18px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  background: var(--lc-surface-bar);
  border-bottom: 1px solid var(--lc-border);
  box-sizing: border-box;
}

.pd-title-side {
  display: flex;
  align-items: center;
  gap: 11px;
  min-width: 0;
}

.pd-mode-icon {
  width: 34px;
  height: 34px;
  border-radius: 8px;
  flex: none;
  display: grid;
  place-items: center;
  background: var(--lc-brand-soft);
  border: 1px solid var(--lc-brand-border);
  color: var(--lc-brand);
}

.pd-mode-icon.is-role {
  background: var(--lc-violet-soft);
  border-color: var(--lc-violet-border);
  color: var(--lc-violet);
}

.pd-title-text {
  min-width: 0;
}

.pd-title-line {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.pd-title {
  margin: 0;
  font-size: 15px;
  font-weight: 700;
  color: var(--lc-text);
}

.pd-subtitle {
  font-size: 11.5px;
  color: var(--lc-text-3);
  margin-top: 2px;
}

.pd-badge {
  display: inline-flex;
  align-items: center;
  min-height: 22px;
  padding: 1px 7px;
  border-radius: 5px;
  font-size: 11px;
  font-weight: 600;
  line-height: 1.4;
  border: 1px solid transparent;
  white-space: nowrap;
}

.pd-badge.is-brand {
  background: var(--lc-brand-soft);
  color: var(--lc-brand);
  border-color: var(--lc-brand-border);
}

.pd-badge.is-info {
  background: var(--lc-surface-raised);
  color: var(--lc-text-2);
  border-color: var(--lc-border);
}

.pd-badge.is-violet {
  background: var(--lc-violet-soft);
  color: var(--lc-violet);
  border-color: var(--lc-violet-border);
}

.pd-close {
  width: 30px;
  height: 30px;
  border-radius: 6px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--lc-text-3);
  font-size: 20px;
  line-height: 1;
  display: grid;
  place-items: center;
  cursor: pointer;
  flex: none;
}

.pd-close:hover {
  background: var(--lc-surface);
  color: var(--lc-text);
  border-color: var(--lc-border);
}

.pd-body {
  padding: 14px 18px 12px;
  display: grid;
  gap: 10px;
}

.pd-toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.pd-search-box {
  position: relative;
  width: 340px;
  max-width: 100%;
  height: 32px;
}

.pd-search-icon {
  position: absolute;
  left: 10px;
  top: 9px;
  color: var(--lc-text-3);
  pointer-events: none;
}

.pd-search-input {
  width: 100%;
  height: 100%;
  padding: 0 12px 0 32px;
  border-radius: 6px;
  background: var(--lc-surface-sunken);
  border: 1px solid var(--lc-border-strong);
  color: var(--lc-text);
  font-size: 12.5px;
  outline: none;
  box-sizing: border-box;
}

.pd-search-input::placeholder {
  color: var(--lc-text-3);
}

.pd-search-input:focus {
  border-color: var(--lc-signal);
  box-shadow: 0 0 0 2px var(--lc-signal-ring);
}

.pd-toolbar-meta {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 11.5px;
  color: var(--lc-text-3);
  flex-wrap: wrap;
}

.picker-selected {
  padding: 9px 12px;
  border: 1px solid var(--lc-border);
  border-radius: 8px;
  background: var(--lc-surface-raised);
}

.ps-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  font-size: 12px;
  color: var(--lc-text-2);
  font-weight: 600;
}

.ps-count {
  color: var(--lc-brand);
  font-family: ui-monospace, 'SFMono-Regular', Consolas, 'Liberation Mono', monospace;
  font-size: 13px;
}

.ps-clear {
  color: var(--lc-brand);
  font-size: 11.5px;
  font-weight: 600;
}

.ps-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 8px;
  max-height: 88px;
  overflow: auto;
}

.picker-selected-tag {
  margin: 0;
  min-height: 27px;
  padding: 2px 4px 2px 9px;
  border-radius: 6px;
  background: var(--lc-surface);
  border-color: var(--lc-border-strong);
  color: var(--lc-text);
  font-size: 12px;
}

.picker-selected-tag.is-warn {
  background: var(--lc-signal-soft);
  border-color: var(--lc-signal-ring);
  color: var(--lc-signal-text);
  font-weight: 600;
}

.sel-warn-icon {
  margin-right: 3px;
  vertical-align: -2px;
}

.sel-empty {
  width: 100%;
  margin-top: 2px;
  font-size: 11.5px;
  color: var(--lc-text-3);
}

.pd-content {
  min-height: 120px;
}

.pd-footer {
  min-height: 56px;
  padding: 10px 18px;
  background: var(--lc-surface-bar);
  border-top: 1px solid var(--lc-border);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  box-sizing: border-box;
}

.pd-feedback {
  font-size: 11.5px;
  color: var(--lc-text-3);
  min-width: 0;
}

.pd-feedback.is-alert {
  color: var(--lc-danger);
  font-weight: 600;
}

.pd-actions {
  display: flex;
  gap: 9px;
  flex: none;
}
</style>
