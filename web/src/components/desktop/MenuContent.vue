<script setup lang="ts">
import { defineAsyncComponent } from 'vue';
import type { MenuItem } from '@/types/api';
import type { WindowParams } from '@/stores/desktop';
import PlaceholderView from './PlaceholderView.vue';
import ExternalLinkView from './ExternalLinkView.vue';

const MenuManageView = defineAsyncComponent(() => import('@/views/menu/MenuManageView.vue'));
const OrgManageView = defineAsyncComponent(() => import('@/views/org/OrgManageView.vue'));
const RoleManageView = defineAsyncComponent(() => import('@/views/role/RoleManageView.vue'));
const UserManageView = defineAsyncComponent(() => import('@/views/user/UserManageView.vue'));
const FormManageView = defineAsyncComponent(() => import('@/views/form/FormManageView.vue'));
const FormRuntimeView = defineAsyncComponent(() => import('@/views/form/FormRuntimeView.vue'));
const ViewManageView = defineAsyncComponent(() => import('@/views/view/ViewManageView.vue'));
const ViewRuntimeView = defineAsyncComponent(() => import('@/views/view/ViewRuntimeView.vue'));
const DashboardManageView = defineAsyncComponent(() => import('@/views/dashboard/DashboardManageView.vue'));
const DashboardRuntimeView = defineAsyncComponent(() => import('@/views/dashboard/DashboardRuntimeView.vue'));
const FlowManageView = defineAsyncComponent(() => import('@/views/flow/FlowManageView.vue'));
const FlowCenterView = defineAsyncComponent(() => import('@/views/flow/FlowCenterView.vue'));
const ProfileView = defineAsyncComponent(() => import('@/views/profile/ProfileView.vue'));
const FileManageView = defineAsyncComponent(() => import('@/views/file/FileManageView.vue'));
const RecycleBinView = defineAsyncComponent(() => import('@/views/recycle/RecycleBinView.vue'));
const ReleaseManageView = defineAsyncComponent(() => import('@/views/release/ReleaseManageView.vue'));
const SettingsView = defineAsyncComponent(() => import('@/views/settings/SettingsView.vue'));

/**
 * 窗口内容入口：按内置菜单 code 与内容类型渲染对应页面。
 * - 应用管理（app-manage）→ 菜单管理页面
 * - 用户管理（user-manage）→ 用户管理页面
 * - 组织架构（org-manage）→ 组织架构（部门树）页面
 * - 角色管理（role-manage）→ 角色管理页面（窗口内子标签编辑角色）
 * - 个人中心（profile）→ 个人中心页面（头像/账号/部门展示、修改本人资料与密码）
 * - 表单设计（form-design）→ 表单设计列表与设计器
 * - 视图设计（view-design）→ 视图设计列表与设计器
 * - 流程设计（flow-design）→ 流程设计列表与 LogicFlow 设计器
 * - 看板设计（dashboard-design）→ 看板设计列表与网格设计器
 * - 工作台（flow-center）→ 我的待办 / 我的已办 / 我发起的 / 抄送我的 / 草稿（页签内搜索、草稿打开编辑）
 * - 文件管理（file-manage）→ 文件夹树、文件上传/浏览/下载/复制访问地址/重命名/移动/删除
 * - 设置（settings）→ 个人偏好（主题、桌面偏好、待办浮窗开关、快捷入口）
 * - 回收站（recycle-bin）→ 数据（当前账号删除的表单业务记录）/ 文件（当前账号删除的文件）两页签，恢复与彻底删除
 * - 发布管理（release-manage）→ 平台版本发布/切换/删除、SSL 与服务器配置（票 #71）
 * - 外链（external）→ 窗口内 iframe，失败回退新标签页
 * - 表单（form）→ 表单运行时页面（根标签：新增录入，路由或窗口参数带 recordId 时为编辑；表单子标签：params 带 recordId / permissionMenuId）
 * - 视图（view）→ 视图运行时列表页（顶部搜索、表格分页、行操作；窗口参数带 recordId 时加载后直接打开该记录的编辑/只读子标签）
 * - 看板（dashboard）→ 看板运行时窗口（按保存的布局渲染全部图表并拉取聚合数据）
 * - 未识别的内置菜单 → 占位页面
 */
defineProps<{
  menu: MenuItem;
  params?: WindowParams;
  /** 所属窗口的菜单 id（标签上下文内事件按窗口隔离；表单子标签用于保存后关闭自身并通知父列表） */
  windowMenuId?: number;
  /** 承载本内容的标签页 id（根标签为 ROOT_TAB_ID） */
  tabId?: string;
}>();
</script>

<template>
  <MenuManageView v-if="menu.code === 'app-manage'" :menu="menu" />
  <UserManageView v-else-if="menu.code === 'user-manage'" :menu="menu" />
  <OrgManageView v-else-if="menu.code === 'org-manage'" :menu="menu" />
  <RoleManageView v-else-if="menu.code === 'role-manage'" :menu="menu" />
  <ProfileView v-else-if="menu.code === 'profile'" :menu="menu" />
  <FormManageView v-else-if="menu.code === 'form-design'" :menu="menu" />
  <ViewManageView v-else-if="menu.code === 'view-design'" :menu="menu" />
  <DashboardManageView v-else-if="menu.code === 'dashboard-design'" :menu="menu" />
  <FlowManageView v-else-if="menu.code === 'flow-design'" :menu="menu" />
  <FlowCenterView v-else-if="menu.code === 'flow-center'" :menu="menu" :window-menu-id="windowMenuId" />
  <FileManageView v-else-if="menu.code === 'file-manage'" :menu="menu" />
  <SettingsView v-else-if="menu.code === 'settings'" :menu="menu" />
  <RecycleBinView v-else-if="menu.code === 'recycle-bin'" :menu="menu" />
  <ReleaseManageView v-else-if="menu.code === 'release-manage'" :menu="menu" />
  <FormRuntimeView
    v-else-if="menu.contentType === 'form'"
    :menu="menu"
    :record-id="params?.recordId"
    :permission-menu-id="params?.permissionMenuId"
    :submit-menu-id="params?.submitMenuId"
    :window-menu-id="windowMenuId"
    :tab-id="tabId"
    :read-only="params?.readOnly === true"
    :view-edit="params?.viewEdit === true"
    :deleted="params?.deleted === true"
  />
  <ViewRuntimeView
    v-else-if="menu.contentType === 'view'"
    :menu="menu"
    :record-id="params?.recordId"
    :read-only="params?.readOnly === true"
  />
  <DashboardRuntimeView v-else-if="menu.contentType === 'dashboard'" :menu="menu" />
  <ExternalLinkView v-else-if="menu.contentType === 'external'" :menu="menu" />
  <PlaceholderView v-else :menu="menu" />
</template>
