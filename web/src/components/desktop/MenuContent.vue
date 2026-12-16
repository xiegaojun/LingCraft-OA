<script setup lang="ts">
import type { MenuItem } from '@/types/api';
import PlaceholderView from './PlaceholderView.vue';
import ExternalLinkView from './ExternalLinkView.vue';
import MenuManageView from '@/views/menu/MenuManageView.vue';
import ButtonManageView from '@/views/button/ButtonManageView.vue';
import OrgManageView from '@/views/org/OrgManageView.vue';
import UserManageView from '@/views/user/UserManageView.vue';

/**
 * 窗口内容入口：按内置菜单 code 与内容类型渲染对应页面。
 * - 应用管理（app-manage）→ 菜单管理页面
 * - 用户管理（user-manage）→ 用户管理页面
 * - 组织架构（org-manage）→ 组织架构（部门树）页面
 * - 按钮管理（button-manage）→ 按钮管理页面
 * - 外链（external）→ 窗口内 iframe，失败回退新标签页
 * - 表单 / 视图 / 看板及尚未实现的其余内置菜单 → 占位页面（随对应票接入）
 */
defineProps<{
  menu: MenuItem;
}>();
</script>

<template>
  <MenuManageView v-if="menu.code === 'app-manage'" :menu="menu" />
  <UserManageView v-else-if="menu.code === 'user-manage'" :menu="menu" />
  <OrgManageView v-else-if="menu.code === 'org-manage'" :menu="menu" />
  <ButtonManageView v-else-if="menu.code === 'button-manage'" :menu="menu" />
  <ExternalLinkView v-else-if="menu.contentType === 'external'" :menu="menu" />
  <PlaceholderView v-else :menu="menu" />
</template>
