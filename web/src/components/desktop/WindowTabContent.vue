<script setup lang="ts">
import { computed } from 'vue';
import type {
  DashboardItem,
  FlowDesignerContext,
  FlowItem,
  FormItem,
  RoleItem,
  ViewItem,
} from '@/types/api';
import { useDesktopStore, type WindowTab } from '@/stores/desktop';
import FormDesigner from '@/views/form/FormDesigner.vue';
import ViewDesigner from '@/views/view/ViewDesigner.vue';
import DashboardDesigner from '@/views/dashboard/DashboardDesigner.vue';
import FlowDesigner from '@/views/flow/FlowDesigner.vue';
import RoleEditor from '@/views/role/RoleEditor.vue';
import MenuContent from './MenuContent.vue';

/**
 * 窗口子标签内容：按子标签类型渲染表单运行时（合成表单菜单）、设计器或角色编辑等页面。
 * 表单运行时保存/提交审批成功后由自身调用 completeTab 关闭子标签并通知父列表刷新；设计器与角色编辑保存成功后在此关闭子标签并通知父列表刷新。
 */
const props = defineProps<{
  /** 所属窗口的菜单 id（标签上下文内事件按窗口隔离） */
  winMenuId: number;
  tab: WindowTab;
}>();

const desktop = useDesktopStore();

const editingForm = computed<FormItem | null>(() => (props.tab.data as FormItem | null) ?? null);
const editingView = computed<ViewItem | null>(() => (props.tab.data as ViewItem | null) ?? null);
const editingDashboard = computed<DashboardItem | null>(() => (props.tab.data as DashboardItem | null) ?? null);
const flowTabData = computed<FlowItem | FlowDesignerContext | null>(
  () => (props.tab.data as FlowItem | FlowDesignerContext | null) ?? null,
);
const editingFlow = computed<FlowItem | null>(() => {
  const data = flowTabData.value;
  return data && 'definition' in data ? data : null;
});
const flowContext = computed<FlowDesignerContext | null>(() => {
  const data = flowTabData.value;
  return data && !('definition' in data) ? data : null;
});
const editingRole = computed<RoleItem | null>(() => (props.tab.data as RoleItem | null) ?? null);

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
    :window-menu-id="winMenuId"
    @saved="onSaved"
    @cancel="onCancel"
  />
  <ViewDesigner
    v-else-if="tab.kind === 'view-designer'"
    :key="tab.id"
    :view="editingView"
    @saved="onSaved"
    @cancel="onCancel"
  />
  <DashboardDesigner
    v-else-if="tab.kind === 'dashboard-designer'"
    :key="tab.id"
    :dashboard="editingDashboard"
    @saved="onSaved"
    @cancel="onCancel"
  />
  <FlowDesigner
    v-else-if="tab.kind === 'flow-designer'"
    :key="tab.id"
    :flow="editingFlow"
    :context-form="flowContext"
    @saved="onSaved"
    @cancel="onCancel"
  />
  <RoleEditor
    v-else-if="tab.kind === 'role-editor'"
    :key="tab.id"
    :role="editingRole"
    @saved="onSaved"
    @cancel="onCancel"
  />
</template>
