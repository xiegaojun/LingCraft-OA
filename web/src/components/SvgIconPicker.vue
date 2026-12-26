<script setup lang="ts">
import { computed, ref } from 'vue';
import { appIconSvg, SVG_ICON_OPTIONS } from '@/utils/svg-icons';

/** 扁平彩色应用图标选择器（v5 票 #76）：带搜索与网格预览，选中后回填图标键（testidPrefix 区分菜单表单/分组表单复用） */
const props = withDefaults(defineProps<{ modelValue: string; testidPrefix?: string }>(), {
  testidPrefix: 'menu-form',
});
const emit = defineEmits<{ (e: 'update:modelValue', value: string): void }>();

const visible = ref(false);
const keyword = ref('');

const filtered = computed(() => {
  const kw = keyword.value.trim().toLowerCase();
  return kw
    ? SVG_ICON_OPTIONS.filter((opt) => opt.key.toLowerCase().includes(kw) || opt.name.toLowerCase().includes(kw))
    : SVG_ICON_OPTIONS;
});

const selectedOption = computed(() => SVG_ICON_OPTIONS.find((opt) => opt.key === props.modelValue) ?? null);

/** 预览图形按固定像素尺寸生成（网格 28px、触发器 18px），笔画补偿对齐样例 */
function gridGlyph(key: string): string {
  return appIconSvg(key, 28);
}
const triggerGlyph = computed(() => (props.modelValue ? appIconSvg(props.modelValue, 18) : ''));

function choose(key: string): void {
  emit('update:modelValue', key);
  visible.value = false;
}
</script>

<template>
  <el-popover
    v-model:visible="visible"
    placement="bottom-start"
    :width="400"
    trigger="click"
    popper-class="svg-icon-picker-popper"
  >
    <template #reference>
      <button type="button" class="icon-picker-trigger" :data-testid="`${props.testidPrefix}-icon-svg-trigger`">
        <span
          v-if="triggerGlyph"
          class="icon-picker-trigger-glyph"
          aria-hidden="true"
          v-html="triggerGlyph"
        ></span>
        <span v-else class="icon-picker-trigger-plus" aria-hidden="true">＋</span>
        <span class="icon-picker-trigger-label">{{ selectedOption?.name || modelValue || '选择扁平彩色图标' }}</span>
      </button>
    </template>
    <div class="icon-picker-panel" :data-testid="`${props.testidPrefix}-icon-svg-panel`">
      <el-input
        v-model="keyword"
        size="small"
        placeholder="搜索图标（键名或中文名，如 表单 / form）"
        clearable
        :data-testid="`${props.testidPrefix}-icon-svg-search`"
      />
      <div v-if="filtered.length" class="icon-picker-grid">
        <button
          v-for="opt in filtered"
          :key="opt.key"
          type="button"
          class="icon-picker-item"
          :class="{ 'is-selected': opt.key === modelValue }"
          :title="`${opt.name}（${opt.key}）`"
          :data-testid="`svg-icon-option-${opt.key}`"
          @click="choose(opt.key)"
        >
          <span class="icon-picker-item-glyph" aria-hidden="true" v-html="gridGlyph(opt.key)"></span>
          <span class="icon-picker-item-name">{{ opt.name }}</span>
        </button>
      </div>
      <div v-else class="icon-picker-empty">未找到匹配的图标</div>
    </div>
  </el-popover>
</template>

<style scoped>
.icon-picker-trigger {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 220px;
  height: 32px;
  padding: 0 10px;
  background: var(--lc-surface-sunken);
  border: 1px solid var(--lc-border);
  border-radius: var(--lc-radius);
  color: var(--lc-text);
  font-size: 13px;
  cursor: pointer;
}

.icon-picker-trigger:hover {
  border-color: var(--lc-border-strong);
}

.icon-picker-trigger-glyph {
  display: inline-flex;
  width: 18px;
  height: 18px;
}

.icon-picker-trigger-glyph :deep(svg),
.icon-picker-item-glyph :deep(svg) {
  display: block;
  width: 100%;
  height: 100%;
}

.icon-picker-trigger-plus {
  font-size: 14px;
  color: var(--lc-text-3);
}

.icon-picker-trigger-label {
  color: var(--lc-text-2);
}

.icon-picker-panel {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.icon-picker-grid {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 4px;
  max-height: 280px;
  overflow-y: auto;
}

.icon-picker-item {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  padding: 8px 4px;
  background: transparent;
  border: 1px solid transparent;
  border-radius: var(--lc-radius);
  color: var(--lc-text);
  cursor: pointer;
}

.icon-picker-item:hover {
  background: var(--lc-surface-sunken);
  border-color: var(--lc-border);
}

.icon-picker-item.is-selected {
  border-color: var(--lc-signal);
  background: var(--lc-signal-soft);
}

.icon-picker-item-glyph {
  display: inline-flex;
  width: 28px;
  height: 28px;
}

.icon-picker-item-name {
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 10px;
  color: var(--lc-text-3);
}

.icon-picker-empty {
  padding: 20px 0;
  text-align: center;
  font-size: 12px;
  color: var(--lc-text-faint);
}
</style>