<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import { ElMessage, ElMessageBox, type UploadRequestOptions } from 'element-plus';
import { ApiError } from '@/api/http';
import {
  batchDeleteMenus,
  createMenu,
  deleteMenu,
  fetchMenuButtonCatalog,
  fetchMenuButtonConfigs,
  fetchMenuOptions,
  fetchMenus,
  updateMenu,
  uploadMenuIcon,
} from '@/api/menus';
import ListPagination from '@/components/ListPagination.vue';
import ListSelectionBar from '@/components/ListSelectionBar.vue';
import ElementIconPicker from '@/components/ElementIconPicker.vue';
import MenuIcon from '@/components/MenuIcon.vue';
import { usePagedList } from '@/composables/usePagedList';
import { useDesktopStore } from '@/stores/desktop';
import { buttonCategoryLabel, buttonPositionLabel } from '@/utils/button';
import { MENU_ICON_IMAGE_MAX_BYTES, MENU_ICON_IMAGE_TYPES, normalizeMenuIconType } from '@/utils/menu-icons';
import { menuContentTypeLabel } from '@/utils/menu';
import type {
  ButtonItem,
  DashboardOption,
  FormOption,
  MenuButtonConfigInput,
  MenuContentType,
  MenuIconType,
  MenuItem,
  ViewOption,
} from '@/types/api';

/** 应用管理（菜单管理）页面：在「应用管理」内置菜单的窗口中渲染 */
defineProps<{
  menu: MenuItem;
}>();

const desktop = useDesktopStore();

const forms = ref<FormOption[]>([]);
const views = ref<ViewOption[]>([]);
const dashboards = ref<DashboardOption[]>([]);

const {
  items: menus,
  total,
  page,
  pageSize,
  keywordInput,
  loading,
  loadError,
  setTableRef,
  selectedCount,
  selectedIds,
  load,
  search,
  reset,
  handlePageChange,
  handlePageSizeChange,
  handleSelectionChange,
  clearSelection,
  reloadAfterBatchDelete,
} = usePagedList<MenuItem>((query) => fetchMenus(query), '菜单加载失败，请稍后重试');

/** 内置菜单不可删除，禁用勾选 */
function isMenuSelectable(row: MenuItem): boolean {
  return !row.isBuiltin;
}

async function loadForms(): Promise<void> {
  try {
    const options = await fetchMenuOptions();
    forms.value = options.forms;
    views.value = options.views;
    dashboards.value = options.dashboards ?? [];
  } catch {
    // 表单/视图/看板下拉数据加载失败不阻断菜单列表展示
  }
}

/** 桌面图标刷新失败不阻断菜单管理操作 */
async function refreshDesktop(): Promise<void> {
  try {
    await desktop.reloadMenus();
  } catch {
    // ignore
  }
}

/** 菜单增删改后刷新管理列表与桌面图标（桌面图标来自 /api/menus/mine） */
async function refreshAll(): Promise<void> {
  await load();
  await loadForms();
  await refreshDesktop();
}

onMounted(() => {
  void load();
  void loadForms();
});

// ---------- 新增 / 编辑 ----------

type DialogMode = 'create' | 'edit';

const dialogVisible = ref(false);
const dialogMode = ref<DialogMode>('create');
const editing = ref<MenuItem | null>(null);
const formError = ref('');
const saving = ref(false);
const form = reactive<{
  name: string;
  icon: string;
  iconType: MenuIconType;
  sort: number | null;
  contentType: MenuContentType;
  target: string;
  formId: number | null;
  viewId: number | null;
  dashboardId: number | null;
  buttonConfigs: MenuButtonConfigInput[] | null;
}>({
  name: '',
  icon: '',
  iconType: 'text',
  sort: 0,
  contentType: 'external',
  target: '',
  formId: null,
  viewId: null,
  dashboardId: null,
  buttonConfigs: null,
});

/** 按钮配置是否被本次编辑修改过（未修改时不随菜单保存提交，避免覆盖服务端配置） */
const configsDirty = ref(false);

/** 按钮目录候选项（按钮配置弹窗多选数据源） */
const buttonCatalog = ref<ButtonItem[]>([]);
const catalogLoading = ref(false);
const configDialogVisible = ref(false);
const configSelectedIds = ref<number[]>([]);
const configKeyword = ref('');

const filteredConfigCatalog = computed(() => {
  const keyword = configKeyword.value.trim().toLowerCase();
  if (!keyword) {
    return buttonCatalog.value;
  }
  return buttonCatalog.value.filter(
    (button) => button.name.toLowerCase().includes(keyword) || button.code.toLowerCase().includes(keyword),
  );
});

const buttonConfigSummary = computed(() => {
  if (form.buttonConfigs === null) {
    return '使用默认按钮';
  }
  return `已选 ${form.buttonConfigs.length} 个按钮`;
});

const isBuiltinEditing = computed(() => dialogMode.value === 'edit' && Boolean(editing.value?.isBuiltin));
const dialogTitle = computed(() => (dialogMode.value === 'create' ? '新增菜单' : '编辑菜单'));

function nextSort(): number {
  const maxSort = menus.value.reduce((max, menu) => Math.max(max, menu.sort), 0);
  return maxSort + 10;
}

function openCreate(): void {
  dialogMode.value = 'create';
  editing.value = null;
  formError.value = '';
  form.name = '';
  form.icon = '';
  form.iconType = 'text';
  form.sort = nextSort();
  form.contentType = 'external';
  form.target = '';
  form.formId = null;
  form.viewId = null;
  form.dashboardId = null;
  form.buttonConfigs = null;
  configsDirty.value = false;
  void loadForms();
  dialogVisible.value = true;
}

async function openEdit(menu: MenuItem): Promise<void> {
  dialogMode.value = 'edit';
  editing.value = menu;
  formError.value = '';
  form.name = menu.name;
  form.icon = menu.icon;
  form.iconType = normalizeMenuIconType(menu.iconType);
  form.sort = menu.sort;
  form.contentType = menu.contentType === 'builtin' ? 'external' : menu.contentType;
  form.target =
    menu.contentType === 'form' || menu.contentType === 'view' || menu.contentType === 'dashboard'
      ? ''
      : (menu.target ?? '');
  const parsedFormId = menu.contentType === 'form' && menu.target ? Number(menu.target) : NaN;
  form.formId = Number.isInteger(parsedFormId) && parsedFormId > 0 ? parsedFormId : null;
  const parsedViewId = menu.contentType === 'view' && menu.target ? Number(menu.target) : NaN;
  form.viewId = Number.isInteger(parsedViewId) && parsedViewId > 0 ? parsedViewId : null;
  const parsedDashboardId = menu.contentType === 'dashboard' && menu.target ? Number(menu.target) : NaN;
  form.dashboardId = Number.isInteger(parsedDashboardId) && parsedDashboardId > 0 ? parsedDashboardId : null;
  form.buttonConfigs = null;
  configsDirty.value = false;
  try {
    const { configs } = await fetchMenuButtonConfigs(menu.id);
    form.buttonConfigs = configs.map((config) => ({
      buttonId: config.buttonId,
      label: config.label,
      icon: config.icon,
      position: config.position,
      visible: config.visible,
      sort: config.sort,
    }));
  } catch {
    // 按钮配置加载失败不阻断菜单编辑；未修改时不提交按钮配置
    form.buttonConfigs = null;
  }
  void loadForms();
  dialogVisible.value = true;
}

/** 切换内容类型时重置新建菜单的按钮配置（确认配置弹窗后按新内容类型重新带入默认按钮） */
function handleContentTypeChange(): void {
  if (dialogMode.value === 'create') {
    form.buttonConfigs = null;
    configsDirty.value = false;
  }
}

// ---------- 按钮配置弹窗（从按钮目录多选/取消） ----------

async function ensureButtonCatalog(): Promise<void> {
  if (buttonCatalog.value.length > 0) {
    return;
  }
  catalogLoading.value = true;
  try {
    const { buttons } = await fetchMenuButtonCatalog();
    buttonCatalog.value = buttons;
  } catch (error) {
    ElMessage.error(error instanceof ApiError ? error.message : '按钮目录加载失败，请稍后重试');
    throw error;
  } finally {
    catalogLoading.value = false;
  }
}

/** 内容类型对应的默认按钮权限码（新建菜单未显式配置时在弹窗中预选） */
function defaultButtonCodesForType(contentType: MenuContentType): string[] {
  if (contentType === 'form') {
    return ['action:submit', 'action:save', 'action:saveDraft'];
  }
  if (contentType === 'view') {
    return ['action:add', 'action:edit', 'action:delete', 'action:view'];
  }
  return [];
}

async function openButtonConfigDialog(): Promise<void> {
  try {
    await ensureButtonCatalog();
  } catch {
    return;
  }
  configKeyword.value = '';
  if (form.buttonConfigs !== null) {
    configSelectedIds.value = form.buttonConfigs.map((config) => config.buttonId);
  } else {
    const ids: number[] = [];
    for (const code of defaultButtonCodesForType(form.contentType)) {
      const button = buttonCatalog.value.find((item) => item.code === code);
      if (button) {
        ids.push(button.id);
      }
    }
    configSelectedIds.value = ids;
  }
  configDialogVisible.value = true;
}

function isConfigSelected(buttonId: number): boolean {
  return configSelectedIds.value.includes(buttonId);
}

function toggleConfigButton(buttonId: number, checked: boolean): void {
  if (checked) {
    if (!configSelectedIds.value.includes(buttonId)) {
      configSelectedIds.value = [...configSelectedIds.value, buttonId];
    }
  } else {
    configSelectedIds.value = configSelectedIds.value.filter((id) => id !== buttonId);
  }
}

function handleConfigCheckChange(buttonId: number, value: boolean | string | number): void {
  toggleConfigButton(buttonId, Boolean(value));
}

/** 确认按钮配置：按选择顺序生成配置入参（保留已选按钮的本地覆盖，新增按钮使用目录默认值） */
function confirmButtonConfig(): void {
  const existingByButtonId = new Map((form.buttonConfigs ?? []).map((config) => [config.buttonId, config]));
  form.buttonConfigs = configSelectedIds.value.map((buttonId, index) => {
    const previous = existingByButtonId.get(buttonId);
    return {
      buttonId,
      label: previous?.label ?? null,
      icon: previous?.icon ?? null,
      position: previous?.position ?? null,
      visible: previous?.visible ?? true,
      sort: (index + 1) * 10,
    };
  });
  configsDirty.value = true;
  configDialogVisible.value = false;
}

/** 切换图标类型时清空已选图标（不同类型取值不通用：emoji / 图标名 / 图片地址） */
function handleIconTypeChange(): void {
  form.icon = '';
}

/** 图片图标上传前校验：仅 PNG/JPG/WebP 且 ≤2MB */
function validateIconImage(file: File): boolean {
  if (!MENU_ICON_IMAGE_TYPES.includes(file.type)) {
    ElMessage.error('仅支持 PNG/JPG/WebP 格式的图片');
    return false;
  }
  if (file.size > MENU_ICON_IMAGE_MAX_BYTES) {
    ElMessage.error('图片不能超过 2MB');
    return false;
  }
  return true;
}

/** 上传图片图标：复用文件域上传（source=system 日期归档），成功后回填图片直链 */
async function handleIconUpload(options: UploadRequestOptions): Promise<void> {
  if (!validateIconImage(options.file)) {
    return;
  }
  try {
    const uploaded = await uploadMenuIcon(options.file);
    if (uploaded.length > 0) {
      form.icon = uploaded[0].url;
      ElMessage.success('图标图片已上传');
    }
  } catch (error) {
    ElMessage.error(error instanceof ApiError ? error.message : '图标上传失败，请稍后重试');
  }
}

async function handleSubmit(): Promise<void> {
  if (saving.value) {
    return;
  }
  formError.value = '';
  if (form.sort === null || !Number.isInteger(form.sort)) {
    formError.value = '排序必须是整数';
    return;
  }
  if (form.contentType === 'form' && form.formId === null) {
    formError.value = '请选择目标表单';
    return;
  }
  if (form.contentType === 'view' && form.viewId === null) {
    formError.value = '请选择目标视图';
    return;
  }
  if (form.contentType === 'dashboard' && form.dashboardId === null) {
    formError.value = '请选择目标看板';
    return;
  }
  const sort: number = form.sort;
  const name = form.name.trim();
  const icon = form.icon.trim();
  const iconType = form.iconType;
  const target =
    form.contentType === 'form'
      ? String(form.formId)
      : form.contentType === 'view'
        ? String(form.viewId)
        : form.contentType === 'dashboard'
          ? String(form.dashboardId)
          : form.target.trim();
  const buttonConfigsPayload =
    dialogMode.value === 'create'
      ? (form.buttonConfigs ?? undefined)
      : configsDirty.value
        ? (form.buttonConfigs ?? [])
        : undefined;
  saving.value = true;
  try {
    if (dialogMode.value === 'create') {
      await createMenu({
        name,
        icon,
        iconType,
        sort,
        contentType: form.contentType,
        target,
        ...(buttonConfigsPayload !== undefined ? { buttonConfigs: buttonConfigsPayload } : {}),
      });
      ElMessage.success('菜单已创建');
    } else if (editing.value) {
      if (editing.value.isBuiltin) {
        // 内置菜单只允许修改名称/图标/排序，并可配置按钮（含清空）
        await updateMenu(editing.value.id, {
          name,
          icon,
          iconType,
          sort,
          ...(buttonConfigsPayload !== undefined ? { buttonConfigs: buttonConfigsPayload } : {}),
        });
      } else {
        await updateMenu(editing.value.id, {
          name,
          icon,
          iconType,
          sort,
          contentType: form.contentType,
          target,
          ...(buttonConfigsPayload !== undefined ? { buttonConfigs: buttonConfigsPayload } : {}),
        });
      }
      ElMessage.success('菜单已保存');
    }
    dialogVisible.value = false;
    await refreshAll();
  } catch (error) {
    formError.value = error instanceof ApiError ? error.message : '保存失败，请稍后重试';
  } finally {
    saving.value = false;
  }
}

// ---------- 删除 ----------

async function handleDelete(menu: MenuItem): Promise<void> {
  if (menu.isBuiltin) {
    return;
  }
  try {
    await ElMessageBox.confirm(`确定删除菜单「${menu.name}」吗？删除后其按钮也将一并清理。`, '删除菜单', {
      type: 'warning',
      confirmButtonText: '删除',
      cancelButtonText: '取消',
    });
  } catch {
    return;
  }
  try {
    await deleteMenu(menu.id);
    ElMessage.success('菜单已删除');
    await refreshAll();
  } catch (error) {
    ElMessage.error(error instanceof ApiError ? error.message : '删除失败，请稍后重试');
  }
}

/** 批量删除选中菜单：整批原子，任一不可删则整批失败并提示具体原因 */
async function handleBatchDelete(): Promise<void> {
  const ids = [...selectedIds.value];
  if (ids.length === 0) {
    return;
  }
  try {
    await ElMessageBox.confirm(
      `确定删除选中的 ${ids.length} 个菜单吗？删除后其按钮与角色授权也将一并清理。`,
      '批量删除菜单',
      {
        type: 'warning',
        confirmButtonText: '删除',
        cancelButtonText: '取消',
      },
    );
  } catch {
    return;
  }
  try {
    await batchDeleteMenus(ids);
    ElMessage.success('已删除选中的菜单');
    await reloadAfterBatchDelete(ids.length);
    await loadForms();
    await refreshDesktop();
  } catch (error) {
    ElMessage.error(error instanceof ApiError ? error.message : '删除失败，请稍后重试');
  }
}
</script>

<template>
  <div class="manage-page" data-testid="menu-manage-page">
    <header class="manage-toolbar">
      <div class="manage-toolbar-left">
        <el-input
          v-model="keywordInput"
          class="manage-search"
          placeholder="搜索菜单名称"
          clearable
          size="small"
          data-testid="menu-search-input"
          @keyup.enter="search"
        />
        <el-button size="small" data-testid="menu-search-btn" @click="search">搜索</el-button>
        <el-button size="small" data-testid="menu-reset-btn" @click="reset()">重置</el-button>
      </div>
      <div class="manage-toolbar-right">
        <el-button
          type="danger"
          size="small"
          :disabled="selectedCount === 0"
          data-testid="menu-batch-delete-btn"
          @click="handleBatchDelete"
        >
          批量删除
        </el-button>
        <el-button type="primary" size="small" data-testid="menu-create-btn" @click="openCreate">新增菜单</el-button>
      </div>
    </header>

    <div v-if="loadError" class="manage-error" data-testid="menu-load-error">
      <span>{{ loadError }}</span>
      <el-button size="small" type="primary" @click="load">重新加载</el-button>
    </div>

    <template v-else>
      <el-table
        :ref="setTableRef"
        v-loading="loading"
        :data="menus"
        row-key="id"
        size="small"
        border
        empty-text="暂无匹配的菜单"
        data-testid="menu-table"
        @selection-change="handleSelectionChange"
      >
        <el-table-column type="selection" width="44" :selectable="isMenuSelectable" />
        <el-table-column label="图标" width="64" align="center">
          <template #default="{ row }">
            <span class="menu-icon-cell"><MenuIcon :icon="row.icon" :icon-type="row.iconType" /></span>
          </template>
        </el-table-column>
        <el-table-column prop="name" label="名称" min-width="120" show-overflow-tooltip />
        <el-table-column prop="sort" label="排序" width="70" align="center" />
        <el-table-column label="内容类型" width="92" align="center">
          <template #default="{ row }">
            <el-tag size="small" :type="row.isBuiltin ? 'info' : 'success'">{{
              menuContentTypeLabel(row.contentType)
            }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="目标" min-width="160" show-overflow-tooltip>
          <template #default="{ row }">
            <span v-if="row.contentType === 'form'" class="menu-target-cell">
              表单：{{ row.targetName || `#${row.target}` }}
            </span>
            <span v-else-if="row.contentType === 'view'" class="menu-target-cell">
              视图：{{ row.targetName || `#${row.target}` }}
            </span>
            <span v-else-if="row.contentType === 'dashboard'" class="menu-target-cell">
              看板：{{ row.targetName || `#${row.target}` }}
            </span>
            <span v-else-if="row.target" class="menu-target-cell">{{ row.target }}</span>
            <span v-else class="menu-target-empty">—</span>
          </template>
        </el-table-column>
        <el-table-column label="来源" width="76" align="center">
          <template #default="{ row }">
            <span
              :class="row.isBuiltin ? 'menu-origin-builtin' : 'menu-origin-custom'"
              :title="row.isBuiltin ? '内置菜单不可删除，不可勾选批量删除' : undefined"
            >
              {{ row.isBuiltin ? '内置' : '自定义' }}
            </span>
          </template>
        </el-table-column>
        <el-table-column label="操作" width="140" align="center" fixed="right">
          <template #default="{ row }">
            <div class="row-actions">
              <el-button size="small" link type="primary" data-testid="menu-edit-btn" @click="openEdit(row)">
                编辑
              </el-button>
              <el-button
                size="small"
                link
                type="danger"
                :disabled="row.isBuiltin"
                :title="row.isBuiltin ? '内置菜单不可删除' : undefined"
                data-testid="menu-delete-btn"
                @click="handleDelete(row)"
              >
                删除
              </el-button>
            </div>
          </template>
        </el-table-column>
      </el-table>

      <footer class="list-footer">
        <ListSelectionBar :count="selectedCount" testid="menu" @clear="clearSelection" />
        <ListPagination
          :page="page"
          :page-size="pageSize"
          :total="total"
          testid="menu"
          @page-change="handlePageChange"
          @size-change="handlePageSizeChange"
        />
      </footer>
    </template>

    <el-dialog
      v-model="dialogVisible"
      :title="dialogTitle"
      width="520px"
      :close-on-click-modal="false"
      append-to-body
      destroy-on-close
    >
      <el-alert
        v-if="formError"
        :title="formError"
        type="error"
        :closable="false"
        show-icon
        class="dialog-error"
        data-testid="menu-form-error"
      />
      <el-form label-width="88px" data-testid="menu-form" @submit.prevent>
        <el-form-item label="名称" required>
          <el-input v-model="form.name" placeholder="请输入菜单名称" maxlength="64" data-testid="menu-form-name" />
        </el-form-item>
        <el-form-item label="图标类型" required>
          <el-radio-group v-model="form.iconType" data-testid="menu-form-icon-type" @change="handleIconTypeChange">
            <el-radio-button value="text">文字</el-radio-button>
            <el-radio-button value="element">Element 图标</el-radio-button>
            <el-radio-button value="image">上传图片</el-radio-button>
          </el-radio-group>
        </el-form-item>
        <el-form-item label="图标" required>
          <div class="icon-editor" data-testid="menu-form-icon-editor">
            <el-input
              v-if="form.iconType === 'text'"
              v-model="form.icon"
              placeholder="请输入图标（如 🔗 或 emoji）"
              maxlength="64"
              data-testid="menu-form-icon"
            />
            <ElementIconPicker v-else-if="form.iconType === 'element'" v-model="form.icon" />
            <div v-else class="icon-upload-row">
              <el-upload
                class="icon-upload"
                :show-file-list="false"
                :http-request="handleIconUpload"
                accept="image/png,image/jpeg,image/webp"
              >
                <el-button size="small" data-testid="menu-form-icon-upload">
                  {{ form.icon ? '更换图片' : '上传图片' }}
                </el-button>
              </el-upload>
              <span class="icon-upload-hint">PNG/JPG/WebP，不超过 2MB</span>
            </div>
            <div class="icon-preview-row">
              <span class="icon-preview-label">预览</span>
              <span class="icon-preview-box" data-testid="menu-form-icon-preview">
                <MenuIcon v-if="form.icon" :icon="form.icon" :icon-type="form.iconType" />
                <span v-else class="icon-preview-empty">未选择图标</span>
              </span>
            </div>
          </div>
        </el-form-item>
        <el-form-item label="排序" required>
          <el-input-number
            v-model="form.sort"
            :step="10"
            :min="0"
            :max="999999"
            controls-position="right"
            data-testid="menu-form-sort"
          />
        </el-form-item>
        <el-form-item label="内容类型" required>
          <el-tag v-if="isBuiltinEditing" type="info">内置（不可修改）</el-tag>
          <el-select
            v-else
            v-model="form.contentType"
            class="dialog-select"
            data-testid="menu-form-content-type"
            @change="handleContentTypeChange"
          >
            <el-option label="外链" value="external" />
            <el-option label="表单" value="form" />
            <el-option label="视图" value="view" />
            <el-option label="看板" value="dashboard" />
          </el-select>
        </el-form-item>
        <el-form-item v-if="!isBuiltinEditing && form.contentType === 'form'" label="目标表单" required>
          <el-select
            v-model="form.formId"
            class="dialog-select"
            placeholder="请选择目标表单"
            filterable
            data-testid="menu-form-target-form"
          >
            <el-option v-for="formItem in forms" :key="formItem.id" :label="formItem.name" :value="formItem.id" />
          </el-select>
        </el-form-item>
        <el-form-item v-else-if="!isBuiltinEditing && form.contentType === 'view'" label="目标视图" required>
          <el-select
            v-model="form.viewId"
            class="dialog-select"
            placeholder="请选择目标视图"
            filterable
            data-testid="menu-form-target-view"
          >
            <el-option v-for="viewItem in views" :key="viewItem.id" :label="viewItem.name" :value="viewItem.id" />
          </el-select>
        </el-form-item>
        <el-form-item v-else-if="!isBuiltinEditing && form.contentType === 'dashboard'" label="目标看板" required>
          <el-select
            v-model="form.dashboardId"
            class="dialog-select"
            placeholder="请选择目标看板"
            filterable
            data-testid="menu-form-target-dashboard"
          >
            <el-option
              v-for="dashboardItem in dashboards"
              :key="dashboardItem.id"
              :label="dashboardItem.name"
              :value="dashboardItem.id"
            />
          </el-select>
        </el-form-item>
        <el-form-item v-else-if="!isBuiltinEditing" label="目标地址" required>
          <el-input
            v-model="form.target"
            placeholder="https://example.com/page"
            maxlength="512"
            data-testid="menu-form-target"
          />
        </el-form-item>
        <el-form-item label="按钮配置">
          <div class="button-config-trigger">
            <el-button size="small" data-testid="menu-form-button-config-btn" @click="openButtonConfigDialog">
              配置按钮
            </el-button>
            <span class="button-config-summary" data-testid="menu-form-button-config-summary">{{
              buttonConfigSummary
            }}</span>
          </div>
        </el-form-item>
        <p v-if="!isBuiltinEditing && form.contentType === 'form'" class="dialog-hint">
          表单菜单在窗口内打开该表单的录入页；保存后将自动生成默认按钮并带入按钮配置「提交」「保存」「保存草稿」（v1
          兼容权限码 menu:&lt;菜单ID&gt;:submit）。
        </p>
        <p v-else-if="!isBuiltinEditing && form.contentType === 'view'" class="dialog-hint">
          视图菜单在窗口内打开该视图的列表页（顶部搜索、表格分页、行操作）；保存后将自动生成默认按钮并带入按钮配置「新增」「编辑」「删除」「查看」（v1
          兼容权限码 menu:&lt;菜单ID&gt;:add / edit / delete）。
        </p>
        <p v-else-if="!isBuiltinEditing && form.contentType === 'dashboard'" class="dialog-hint">
          看板菜单在窗口内打开该看板的只读看板窗口（按保存的布局渲染全部图表并拉取统计数据）；看板菜单默认不带入按钮配置。
        </p>
        <p v-else-if="!isBuiltinEditing" class="dialog-hint">
          目标地址须为 http(s) URL。外链在窗口内嵌入打开；目标站点拒绝嵌入或加载失败时回退到浏览器新标签页并提示。
        </p>
        <p v-else class="dialog-hint">
          内置菜单不可修改内容类型与目标，仅可修改名称、图标与排序；可配置按钮（可为空）。
        </p>
      </el-form>
      <template #footer>
        <el-button data-testid="menu-form-cancel" @click="dialogVisible = false">取消</el-button>
        <el-button type="primary" :loading="saving" data-testid="menu-form-submit" @click="handleSubmit"
          >保存</el-button
        >
      </template>
    </el-dialog>

    <el-dialog
      v-model="configDialogVisible"
      title="按钮配置"
      width="600px"
      :close-on-click-modal="false"
      append-to-body
      destroy-on-close
    >
      <div class="button-config-dialog" data-testid="menu-button-config-dialog">
        <div class="button-config-toolbar">
          <el-input
            v-model="configKeyword"
            class="button-config-search"
            size="small"
            placeholder="搜索按钮名称/权限码"
            clearable
            data-testid="menu-button-config-search"
          />
          <span class="button-config-selected" data-testid="menu-button-config-count">
            已选 {{ configSelectedIds.length }} 个按钮
          </span>
        </div>
        <div v-loading="catalogLoading" class="button-config-list">
          <div
            v-for="button in filteredConfigCatalog"
            :key="button.id"
            class="button-config-option"
            :data-testid="`menu-button-config-option-${button.code}`"
          >
            <el-checkbox
              :model-value="isConfigSelected(button.id)"
              @change="handleConfigCheckChange(button.id, $event)"
            />
            <span class="button-config-option-icon">
              <MenuIcon v-if="button.icon" :icon="button.icon" icon-type="element" />
              <span v-else>—</span>
            </span>
            <span class="button-config-option-name">{{ button.name }}</span>
            <code class="permission-code">{{ button.code }}</code>
            <span class="button-config-option-meta">
              {{ buttonCategoryLabel(button.category) }} · {{ buttonPositionLabel(button.position) }}
            </span>
            <el-tag size="small" :type="button.builtin ? 'info' : 'success'">
              {{ button.builtin ? '内置' : '自定义' }}
            </el-tag>
          </div>
          <div v-if="filteredConfigCatalog.length === 0" class="button-config-empty">未找到匹配的按钮</div>
        </div>
      </div>
      <template #footer>
        <el-button data-testid="menu-button-config-cancel" @click="configDialogVisible = false">取消</el-button>
        <el-button type="primary" data-testid="menu-button-config-confirm" @click="confirmButtonConfig">
          确定
        </el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.manage-search {
  width: 220px;
}

.menu-icon-cell {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 16px;
  line-height: 1;
}

.icon-editor {
  display: flex;
  flex-direction: column;
  gap: 8px;
  width: 100%;
}

.icon-upload-row {
  display: flex;
  align-items: center;
  gap: 10px;
}

.icon-upload-hint {
  font-size: 12px;
  color: var(--lc-text-3);
}

.icon-preview-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.icon-preview-label {
  font-size: 12px;
  color: var(--lc-text-3);
}

.icon-preview-box {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 36px;
  height: 36px;
  padding: 0 8px;
  background: var(--lc-surface-sunken);
  border: 1px solid var(--lc-border);
  border-radius: var(--lc-radius);
  font-size: 20px;
  line-height: 1;
}

.icon-preview-empty {
  font-size: 12px;
  color: var(--lc-text-faint);
}

.menu-target-cell {
  font-size: 12px;
  color: var(--lc-text-3);
}

.menu-target-empty {
  color: var(--lc-text-faint);
}

.menu-origin-builtin {
  font-size: 12px;
  color: var(--lc-text-muted);
}

.menu-origin-custom {
  font-size: 12px;
  color: var(--lc-success);
}

.button-config-trigger {
  display: flex;
  align-items: center;
  gap: 10px;
}

.button-config-summary {
  font-size: 12px;
  color: var(--lc-text-3);
}

.button-config-dialog {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.button-config-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.button-config-search {
  width: 240px;
}

.button-config-selected {
  font-size: 12px;
  color: var(--lc-text-3);
}

.button-config-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: 360px;
  min-height: 120px;
  overflow-y: auto;
  padding: 4px;
  border: 1px solid var(--lc-border);
  border-radius: var(--lc-radius);
  background: var(--lc-surface-sunken);
}

.button-config-option {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 6px 8px;
  border-radius: var(--lc-radius-sm);
}

.button-config-option:hover {
  background: var(--lc-surface-raised);
}

.button-config-option-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  font-size: 16px;
  color: var(--lc-text-2);
}

.button-config-option-name {
  min-width: 72px;
  font-size: 13px;
  color: var(--lc-text);
}

.button-config-option-meta {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
  color: var(--lc-text-3);
}

.permission-code {
  font-family: 'Cascadia Mono', Consolas, monospace;
  font-size: 12px;
  color: var(--lc-text);
  background: var(--lc-surface-raised);
  border: 1px solid var(--lc-border);
  padding: 1px 6px;
  border-radius: var(--lc-radius-sm);
}

.button-config-empty {
  padding: 24px 0;
  text-align: center;
  font-size: 12px;
  color: var(--lc-text-faint);
}
</style>
