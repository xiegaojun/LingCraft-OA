<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue';
import { ElMessage, type UploadRequestOptions } from 'element-plus';
import { ApiError } from '@/api/http';
import { uploadMenuIcon } from '@/api/menus';
import ElementIconPicker from '@/components/ElementIconPicker.vue';
import SvgIconPicker from '@/components/SvgIconPicker.vue';
import MenuIcon from '@/components/MenuIcon.vue';
import { useDesktopStore } from '@/stores/desktop';
import { MENU_ICON_IMAGE_MAX_BYTES, MENU_ICON_IMAGE_TYPES, normalizeMenuIconType } from '@/utils/menu-icons';
import type { DesktopGroup, MenuIconType } from '@/types/api';

/**
 * 桌面分组新增/编辑弹窗（桌面右键「新增分组」与分组右键「编辑」共用）：
 * 字段与菜单图标口径一致：名称、图标类型（文字/Element 图标/上传图片）、图标、排序。
 */
const props = defineProps<{
  modelValue: boolean;
  /** 编辑目标分组；null 表示新增 */
  group: DesktopGroup | null;
}>();

const emit = defineEmits<{
  (e: 'update:modelValue', value: boolean): void;
  (e: 'saved'): void;
}>();

const desktop = useDesktopStore();
const saving = ref(false);
const formError = ref('');
const form = reactive<{
  name: string;
  icon: string;
  iconType: MenuIconType;
  sort: number | null;
}>({
  name: '',
  icon: '',
  iconType: 'text',
  sort: 0,
});

const visible = computed({
  get: () => props.modelValue,
  set: (value: boolean) => emit('update:modelValue', value),
});

const dialogTitle = computed(() => (props.group ? '编辑分组' : '新增分组'));

/** 新分组默认排在现有分组最后（排序值 + 10） */
function nextGroupSort(): number {
  const maxSort = desktop.groups.reduce((max, item) => Math.max(max, item.sort), 0);
  return maxSort + 10;
}

watch(
  () => props.modelValue,
  (open) => {
    if (!open) return;
    formError.value = '';
    saving.value = false;
    if (props.group) {
      form.name = props.group.name;
      form.icon = props.group.icon;
      form.iconType = normalizeMenuIconType(props.group.iconType);
      form.sort = props.group.sort;
    } else {
      form.name = '';
      form.icon = '';
      form.iconType = 'text';
      form.sort = nextGroupSort();
    }
  },
  { immediate: true },
);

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
  const name = form.name.trim();
  const icon = form.icon.trim();
  if (!name) {
    formError.value = '请输入分组名称';
    return;
  }
  if (!icon) {
    formError.value = '请输入分组图标';
    return;
  }
  if (form.sort === null || !Number.isInteger(form.sort)) {
    formError.value = '排序必须是整数';
    return;
  }
  const sort: number = form.sort;
  const iconType = form.iconType;
  saving.value = true;
  try {
    if (props.group) {
      await desktop.updateGroup(props.group.id, { name, icon, iconType, sort });
      ElMessage.success('分组已保存');
    } else {
      await desktop.addGroup({ name, icon, iconType, sort });
      ElMessage.success('分组已创建');
    }
    emit('saved');
    visible.value = false;
  } catch (error) {
    formError.value = error instanceof ApiError ? error.message : '保存失败，请稍后重试';
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <el-dialog
    v-model="visible"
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
      class="group-dialog-error"
      data-testid="group-form-error"
    />
    <el-form label-width="88px" data-testid="group-form" @submit.prevent>
      <el-form-item label="名称" required>
        <el-input v-model="form.name" placeholder="请输入分组名称" maxlength="64" data-testid="group-form-name" />
      </el-form-item>
      <el-form-item label="图标类型" required>
        <el-radio-group v-model="form.iconType" data-testid="group-form-icon-type" @change="handleIconTypeChange">
          <el-radio-button value="text">文字</el-radio-button>
          <el-radio-button value="element">Element 图标</el-radio-button>
          <el-radio-button value="svg">扁平彩色图标</el-radio-button>
          <el-radio-button value="image">上传图片</el-radio-button>
        </el-radio-group>
      </el-form-item>
      <el-form-item label="图标" required class="group-icon-form-item">
        <div class="group-icon-editor" data-testid="group-form-icon-editor">
          <el-input
            v-if="form.iconType === 'text'"
            v-model="form.icon"
            placeholder="请输入图标（如 📁 或 emoji）"
            maxlength="64"
            data-testid="group-form-icon"
          />
          <ElementIconPicker v-else-if="form.iconType === 'element'" v-model="form.icon" testid-prefix="group-form" />
          <SvgIconPicker v-else-if="form.iconType === 'svg'" v-model="form.icon" testid-prefix="group-form" />
          <div v-else class="group-icon-upload-row">
            <el-upload
              class="group-icon-upload"
              :show-file-list="false"
              :http-request="handleIconUpload"
              accept="image/png,image/jpeg,image/webp"
            >
              <el-button size="small" data-testid="group-form-icon-upload">
                {{ form.icon ? '更换图片' : '上传图片' }}
              </el-button>
            </el-upload>
            <span class="group-icon-upload-hint">PNG/JPG/WebP，不超过 2MB</span>
          </div>
          <div class="group-icon-preview-row">
            <span class="group-icon-preview-label">预览</span>
            <span class="group-icon-preview-box" data-testid="group-form-icon-preview">
              <MenuIcon v-if="form.icon" :icon="form.icon" :icon-type="form.iconType" />
              <span v-else class="group-icon-preview-empty">未选择图标</span>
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
          data-testid="group-form-sort"
        />
      </el-form-item>
      <p class="group-dialog-hint">
        分组只影响本人的桌面图标收纳，不改变菜单与权限；把桌面应用拖到分组图标上即可移入，双击分组图标打开分组面板。
      </p>
    </el-form>
    <template #footer>
      <el-button data-testid="group-form-cancel" @click="visible = false">取消</el-button>
      <el-button type="primary" :loading="saving" data-testid="group-form-submit" @click="handleSubmit">保存</el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
.group-dialog-error {
  margin-bottom: 12px;
}

.group-icon-form-item :deep(.el-form-item__label) {
  white-space: nowrap;
}

.group-icon-editor {
  display: flex;
  flex-direction: column;
  gap: 8px;
  width: 100%;
}

.group-icon-upload-row {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: nowrap;
}

.group-icon-upload-hint {
  font-size: 12px;
  color: var(--lc-text-3);
  white-space: nowrap;
}

.group-icon-preview-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.group-icon-preview-label {
  font-size: 12px;
  color: var(--lc-text-3);
}

.group-icon-preview-box {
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

.group-icon-preview-empty {
  font-size: 12px;
  color: var(--lc-text-faint);
}

.group-dialog-hint {
  margin: 0;
  font-size: 12px;
  line-height: 1.6;
  color: var(--lc-text-3);
}
</style>
