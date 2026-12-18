<script setup lang="ts">
import { computed } from 'vue';
import type { FormItem } from '@/types/api';
import { useDesktopStore, type WindowTab } from '@/stores/desktop';
import FormDesigner from '@/views/form/FormDesigner.vue';
import MenuContent from './MenuContent.vue';

/**
 * 窗口子标签内容：按子标签类型渲染表单运行时（合成表单菜单）或设计器等页面。
 * 表单运行时保存成功后由自身调用 completeTab 关闭子标签并通知父列表刷新；设计器保存成功后在此关闭子标签。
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
  <MenuContent
    v-if="tab.kind === 'form' && tab.menu"
    :menu="tab.menu"
    :params="tab.params"
    :window-menu-id="winMenuId"
    :tab-id="tab.id"
  />
  <FormDesigner
    v-else-if="tab.kind === 'form-designer'"
    :key="tab.id"
    :form="editingForm"
    @saved="onSaved"
    @cancel="onCancel"
  />
</template>
