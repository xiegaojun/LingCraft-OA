<script setup lang="ts">
import { computed, ref } from 'vue';
import { ELEMENT_ICON_OPTIONS, elementIconComponent } from '@/utils/menu-icons';

/** Element Plus 图标选择器：带搜索与网格预览，选中后回填图标名（testidPrefix 区分菜单表单/按钮表单复用） */
const props = withDefaults(defineProps<{ modelValue: string; testidPrefix?: string }>(), {
  testidPrefix: 'menu-form',
});
const emit = defineEmits<{ (e: 'update:modelValue', value: string): void }>();

const visible = ref(false);
const keyword = ref('');

const filtered = computed(() => {
  const kw = keyword.value.trim().toLowerCase();
  return kw ? ELEMENT_ICON_OPTIONS.filter((name) => name.toLowerCase().includes(kw)) : ELEMENT_ICON_OPTIONS;
});

const selectedComponent = computed(() => (props.modelValue ? elementIconComponent(props.modelValue) : null));

function choose(name: string): void {
  emit('update:modelValue', name);
  visible.value = false;
}
</script>

<template>
  <el-popover
    v-model:visible="visible"
    placement="bottom-start"
    :width="400"
    trigger="click"
    popper-class="element-icon-picker-popper"
  >
    <template #reference>
      <button type="button" class="icon-picker-trigger" :data-testid="`${props.testidPrefix}-icon-element-trigger`">
        <el-icon v-if="selectedComponent" class="icon-picker-trigger-glyph" aria-hidden="true">
          <component :is="selectedComponent" />
        </el-icon>
        <span v-else class="icon-picker-trigger-plus" aria-hidden="true">＋</span>
        <span class="icon-picker-trigger-label">{{ modelValue || '选择 Element 图标' }}</span>
      </button>
    </template>
    <div class="icon-picker-panel" :data-testid="`${props.testidPrefix}-icon-element-panel`">
      <el-input
        v-model="keyword"
        size="small"
        placeholder="搜索图标名称（英文，如 setting）"
        clearable
        :data-testid="`${props.testidPrefix}-icon-element-search`"
      />
      <div v-if="filtered.length" class="icon-picker-grid">
        <button
          v-for="name in filtered"
          :key="name"
          type="button"
          class="icon-picker-item"
          :class="{ 'is-selected': name === modelValue }"
          :title="name"
          :data-testid="`element-icon-option-${name}`"
          @click="choose(name)"
        >
          <el-icon class="icon-picker-item-glyph" aria-hidden="true">
            <component :is="elementIconComponent(name)" />
          </el-icon>
          <span class="icon-picker-item-name">{{ name }}</span>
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
  font-size: 16px;
  color: var(--lc-text);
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
  font-size: 20px;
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
