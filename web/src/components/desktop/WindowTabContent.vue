<script setup lang="ts">
import { computed } from 'vue';
import type { FormItem } from '@/types/api';
import { useDesktopStore, type WindowTab } from '@/stores/desktop';
import FormDesigner from '@/views/form/FormDesigner.vue';

/**
 * 窗口子标签内容：按子标签类型渲染设计器等页面。
 * 保存成功后自动关闭当前子标签并通知同窗口父列表刷新（completeTab）；取消直接关闭子标签。
 */
const props = defineProps<{
  /** 所属窗口的菜单 id（标签上下文内事件按窗口隔离） */
  winMenuId: number;
  tab: WindowTab;
}>();

const desktop = useDesktopStore();

const editingForm = computed<FormItem | null>(() => (props.tab.data as FormItem | null) ?? null);

function onSaved(): void {
  desktop.completeTab(props.winMenuId, props.tab.id);
}

function onCancel(): void {
  desktop.closeTab(props.winMenuId, props.tab.id);
}
</script>

<template>
  <FormDesigner
    v-if="tab.kind === 'form-designer'"
    :key="tab.id"
    :form="editingForm"
    @saved="onSaved"
    @cancel="onCancel"
  />
</template>
