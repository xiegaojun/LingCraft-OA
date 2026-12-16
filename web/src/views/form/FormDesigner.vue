<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from 'vue';
import { ElMessage } from 'element-plus';
import type { FormPayload } from '@/api/forms';
import { createForm, updateForm } from '@/api/forms';
import { ApiError } from '@/api/http';
import type { FormItem } from '@/types/api';
import { buildDesignerRules, normalizeDesignerRules } from './form-schema';
import {
  DESIGNER_BASE_RULE,
  DESIGNER_LOCALE,
  DESIGNER_MENU,
  DESIGNER_UPDATE_DEFAULT_RULE,
  FcDesigner,
} from './designer-rules';

/**
 * 表单设计器：内嵌 @form-create/designer（Vue 3），拖入原子组件与组合组件并编辑字段属性。
 * 设计器 JSON 仅作为 schema 来源：保存前规范化为我方字段元数据与布局，由后端校验并建表。
 */
interface DesignerInstance {
  getRule: () => unknown;
  setRule?: (rules: unknown) => void;
}

const props = defineProps<{
  form: FormItem | null;
}>();

const emit = defineEmits<{
  (e: 'saved', form: FormItem): void;
  (e: 'cancel'): void;
}>();

const designerRef = ref<DesignerInstance | null>(null);
const name = ref(props.form?.name ?? '');
const tableName = ref(props.form?.tableName ?? '');
const saving = ref(false);
const errorMessage = ref('');

const isEdit = computed(() => Boolean(props.form));

const designerConfig = {
  showMenuBar: false,
  showPreviewBtn: false,
  showSaveBtn: false,
  showDevice: false,
  showInputData: false,
  showJsonPreview: false,
  showAi: false,
  showLanguage: false,
  showControl: false,
  showCustomProps: false,
  showEventForm: false,
  showStyleForm: false,
  showPropsForm: true,
  showValidateForm: true,
  showBaseForm: true,
  showFormConfig: false,
  showConfig: true,
  validateOnlyRequired: true,
  fieldReadonly: false,
  autoActive: true,
  exitConfirm: false,
  baseRule: DESIGNER_BASE_RULE,
  updateDefaultRule: DESIGNER_UPDATE_DEFAULT_RULE,
};

onMounted(async () => {
  if (!props.form) return;
  await nextTick();
  designerRef.value?.setRule?.(buildDesignerRules(props.form));
});

function handleCancel(): void {
  emit('cancel');
}

async function handleSave(): Promise<void> {
  if (saving.value) return;
  errorMessage.value = '';
  const formName = name.value.trim();
  if (!formName) {
    errorMessage.value = '请输入表单名称';
    return;
  }
  let rules: unknown;
  try {
    rules = designerRef.value?.getRule?.();
  } catch {
    errorMessage.value = '设计器数据读取失败，请稍后重试';
    return;
  }
  let fields;
  let layout;
  try {
    const schema = normalizeDesignerRules(rules);
    fields = schema.fields;
    layout = schema.layout;
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '表单设计数据不合法';
    return;
  }

  saving.value = true;
  try {
    let saved: FormItem;
    if (props.form) {
      saved = await updateForm(props.form.id, { name: formName, fields, layout });
      ElMessage.success('表单已保存');
    } else {
      const payload: FormPayload = { name: formName, fields, layout };
      const customTableName = tableName.value.trim();
      if (customTableName) {
        payload.tableName = customTableName;
      }
      saved = await createForm(payload);
      ElMessage.success('表单已保存，业务表已创建');
    }
    emit('saved', saved);
  } catch (error) {
    errorMessage.value = error instanceof ApiError || error instanceof Error ? error.message : '保存失败，请稍后重试';
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <div class="form-designer" data-testid="form-designer">
    <header class="designer-toolbar">
      <el-button size="small" data-testid="designer-back" @click="handleCancel">返回列表</el-button>
      <el-input
        v-model="name"
        size="small"
        class="designer-name"
        placeholder="表单名称"
        maxlength="64"
        data-testid="designer-form-name"
      />
      <el-input
        v-model="tableName"
        size="small"
        class="designer-table"
        :disabled="isEdit"
        :placeholder="isEdit ? '表名不可修改' : '表名（默认 lc_form_<id>，可选）'"
        maxlength="64"
        data-testid="designer-table-name"
      />
      <span class="designer-tip">
        {{ isEdit ? '可调整名称、布局与字段属性（新增/修改类型将在后续版本支持）' : '保存后按字段创建业务表（默认表名 lc_form_<id>）' }}
      </span>
      <el-button type="primary" size="small" :loading="saving" data-testid="designer-save" @click="handleSave">
        保存表单
      </el-button>
    </header>

    <el-alert
      v-if="errorMessage"
      :title="errorMessage"
      type="error"
      :closable="false"
      show-icon
      class="designer-error"
      data-testid="designer-error"
    />

    <div class="designer-canvas">
      <FcDesigner
        ref="designerRef"
        :menu="DESIGNER_MENU"
        :config="designerConfig"
        :locale="DESIGNER_LOCALE"
        height="100%"
      />
    </div>
  </div>
</template>

<style scoped>
.form-designer {
  display: flex;
  flex-direction: column;
  gap: 8px;
  height: 100%;
  min-height: 520px;
  padding: 10px 12px 12px;
  box-sizing: border-box;
  user-select: text;
}

.designer-toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.designer-name {
  width: 170px;
}

.designer-table {
  width: 220px;
}

.designer-tip {
  flex: 1;
  min-width: 120px;
  font-size: 12px;
  color: #64748b;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.designer-error {
  flex: none;
}

.designer-canvas {
  flex: 1;
  min-height: 0;
  overflow: hidden;
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.72);
  border: 1px solid rgba(148, 163, 184, 0.28);
}

.designer-canvas :deep(._fc-designer) {
  min-height: 480px;
}
</style>
