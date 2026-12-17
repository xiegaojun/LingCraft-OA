<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import type { FormPayload } from '@/api/forms';
import { createForm, fetchForms, updateForm } from '@/api/forms';
import { ApiError } from '@/api/http';
import type { FormField, FormFieldType, FormItem } from '@/types/api';
import {
  FIELD_TYPE_LABELS,
  buildDesignerRules,
  normalizeDesignerRules,
  type FieldOverride,
} from './form-schema';
import {
  DESIGNER_BASE_RULE,
  DESIGNER_LOCALE,
  DESIGNER_MENU,
  DESIGNER_UPDATE_DEFAULT_RULE,
  FcDesigner,
  setRelationFormOptions,
} from './designer-rules';

/**
 * 表单设计器：内嵌 @form-create/designer（Vue 3），拖入原子组件与组合组件并编辑字段属性。
 * 设计器 JSON 仅作为 schema 来源：保存前规范化为我方字段元数据与布局，由后端校验并建表。
 * 编辑已保存表单时：拖入组件即新增字段（ADD COLUMN）；右侧「字段演进」面板可修改已保存字段的类型
 * （保存前提示数据转换风险，失败则报错并保持原类型）与隐藏/停用（不删除列与数据）。
 */
interface DesignerInstance {
  getRule: () => unknown;
  setRule?: (rules: unknown) => void;
}

interface EvolutionRow {
  name: string;
  label: string;
  originalType: FormFieldType;
  type: FormFieldType;
  hidden: boolean;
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

const typeOptions = (Object.keys(FIELD_TYPE_LABELS) as FormFieldType[]).map((type) => ({
  value: type,
  label: FIELD_TYPE_LABELS[type],
}));

/** 已保存字段的演进状态（改类型 / 隐藏停用），按列名对应设计器画布中的字段 */
const evolutionRows = ref<EvolutionRow[]>(
  props.form
    ? props.form.fields.map((field) => ({
        name: field.name,
        label: field.label,
        originalType: field.type,
        type: field.type,
        hidden: field.hidden === true,
      }))
    : [],
);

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
  // 关联表单组件的「目标表单」候选项：当前未删除的表单列表
  try {
    setRelationFormOptions(await fetchForms());
  } catch {
    setRelationFormOptions([]);
  }
  if (!props.form) return;
  await nextTick();
  designerRef.value?.setRule?.(buildDesignerRules(props.form));
});

function handleCancel(): void {
  emit('cancel');
}

/** 已保存字段的演进覆盖：仅包含当前面板中的字段（新增字段由设计器规则本身决定） */
function buildOverrides(): Record<string, FieldOverride> {
  const overrides: Record<string, FieldOverride> = {};
  for (const row of evolutionRows.value) {
    overrides[row.name] = { type: row.type, hidden: row.hidden };
  }
  return overrides;
}

/** 修改字段类型前提示数据转换风险；取消返回 false */
async function confirmTypeChanges(fields: FormField[]): Promise<boolean> {
  const changed = evolutionRows.value.filter((row) => row.type !== row.originalType);
  if (changed.length === 0) {
    return true;
  }
  const labelByName = new Map(fields.map((field) => [field.name, field.label]));
  const detail = changed
    .map(
      (row) =>
        `${labelByName.get(row.name) ?? row.label}（${FIELD_TYPE_LABELS[row.originalType]} → ${FIELD_TYPE_LABELS[row.type]}）`,
    )
    .join('、');
  try {
    await ElMessageBox.confirm(
      `以下字段类型将被修改：${detail}。修改字段类型存在数据转换风险：若已有数据无法转换为新类型，保存会失败，且原列类型与字段定义保持不变。是否继续保存？`,
      '修改字段类型确认',
      { type: 'warning', confirmButtonText: '继续保存', cancelButtonText: '取消' },
    );
    return true;
  } catch {
    return false;
  }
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
  let fields: FormField[];
  let layout;
  try {
    const schema = normalizeDesignerRules(rules, buildOverrides());
    fields = schema.fields;
    layout = schema.layout;
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '表单设计数据不合法';
    return;
  }

  if (props.form && !(await confirmTypeChanges(fields))) {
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
        {{
          isEdit
            ? '拖入组件即新增字段；右侧可修改已保存字段类型（保存前提示数据转换风险）或隐藏/停用'
            : '拖入原子/组合/业务组件（关联表单需选目标表单，流水号可设前缀）；保存后按字段创建业务表'
        }}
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

    <div class="designer-body">
      <div class="designer-canvas">
        <FcDesigner
          ref="designerRef"
          :menu="DESIGNER_MENU"
          :config="designerConfig"
          :locale="DESIGNER_LOCALE"
          height="100%"
        />
      </div>

      <aside v-if="isEdit" class="designer-evolution" data-testid="designer-evolution">
        <div class="evolution-title">字段演进</div>
        <p class="evolution-tip">已保存字段可修改类型或隐藏/停用；不删除列与历史数据，新增字段请直接拖入左侧组件。</p>
        <div
          v-for="row in evolutionRows"
          :key="row.name"
          class="evolution-row"
          :data-testid="`evolution-row-${row.name}`"
        >
          <div class="evolution-field">
            <span class="evolution-label">{{ row.label }}</span>
            <code class="evolution-name">{{ row.name }}</code>
          </div>
          <el-select
            v-model="row.type"
            size="small"
            class="evolution-type"
            :data-testid="`evolution-type-${row.name}`"
          >
            <el-option v-for="option in typeOptions" :key="option.value" :label="option.label" :value="option.value" />
          </el-select>
          <el-switch
            v-model="row.hidden"
            size="small"
            active-text="隐藏/停用"
            class="evolution-hidden"
            :data-testid="`evolution-hidden-${row.name}`"
          />
        </div>
      </aside>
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
  color: var(--lc-text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.designer-error {
  flex: none;
}

.designer-body {
  flex: 1;
  min-height: 0;
  display: flex;
  gap: 8px;
}

.designer-canvas {
  flex: 1;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  border-radius: var(--lc-radius-lg);
  background: var(--lc-surface);
  border: 1px solid var(--lc-border);
}

.designer-evolution {
  flex: none;
  width: 230px;
  overflow: auto;
  padding: 10px 10px 12px;
  box-sizing: border-box;
  border-radius: var(--lc-radius-lg);
  background: var(--lc-surface);
  border: 1px solid var(--lc-border);
}

.evolution-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--lc-text);
}

.evolution-tip {
  margin: 4px 0 6px;
  font-size: 12px;
  line-height: 1.5;
  color: var(--lc-text-muted);
}

.evolution-row {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px 0 6px;
  border-top: 1px solid var(--lc-border);
}

.evolution-field {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 6px;
}

.evolution-label {
  font-size: 12px;
  font-weight: 500;
  color: var(--lc-text-2);
}

.evolution-name {
  font-size: 11px;
  color: var(--lc-text-muted);
}

.evolution-type {
  width: 100%;
}

.evolution-hidden {
  align-self: flex-start;
}

.designer-canvas :deep(._fc-designer) {
  min-height: 480px;
}
</style>
