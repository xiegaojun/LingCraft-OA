<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import { useRoute } from 'vue-router';
import { ElMessage } from 'element-plus';
import { createRecord, fetchForm, fetchRecord, updateRecord } from '@/api/forms';
import { ApiError } from '@/api/http';
import type { FormField, FormItem, MenuItem } from '@/types/api';
import RuntimeLayoutNode from './RuntimeLayoutNode.vue';

/**
 * 表单运行时窗口：按菜单绑定的目标表单渲染录入界面（新增录入；路由带 recordId 时为编辑）。
 * 输入控件统一使用 Element Plus；窗口刷新会重新挂载本组件并重置表单数据。
 */
const props = defineProps<{
  menu: MenuItem;
}>();

const route = useRoute();

const loading = ref(true);
const loadError = ref('');
const errorMessage = ref('');
const savedTip = ref('');
const saving = ref(false);
const form = ref<FormItem | null>(null);
const recordId = ref<number | null>(null);
const values = reactive<Record<string, unknown>>({});
const formRef = ref<{ validate: () => Promise<boolean> } | null>(null);

const formId = computed(() => {
  const parsed = Number(props.menu.target);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
});

/** 可见字段（排除隐藏/停用字段）：运行时不显示、不接受输入；历史数据仍保留在后端 */
const visibleFields = computed<FormField[]>(() => (form.value?.fields ?? []).filter((field) => !field.hidden));

const fieldMap = computed<Record<string, FormField>>(() => {
  const map: Record<string, FormField> = {};
  for (const field of visibleFields.value) {
    map[field.name] = field;
  }
  return map;
});

/** 必填校验规则（前端提示；最终以后端应用层校验为准；隐藏字段不参与校验） */
const formRules = computed<Record<string, Array<Record<string, unknown>>>>(() => {
  const rules: Record<string, Array<Record<string, unknown>>> = {};
  for (const field of visibleFields.value) {
    if (!field.required) continue;
    const optionLike = ['radio', 'checkbox', 'select', 'multiSelect', 'date', 'datetime'].includes(field.type);
    rules[field.name] = [
      {
        required: true,
        message: optionLike ? `请选择${field.label}` : `请输入${field.label}`,
        trigger: optionLike ? 'change' : 'blur',
      },
    ];
  }
  return rules;
});

function routeRecordId(): number | null {
  const raw = route.query.recordId;
  const text = Array.isArray(raw) ? raw[0] : raw;
  if (typeof text !== 'string' || !/^\d+$/.test(text)) {
    return null;
  }
  const id = Number(text);
  return Number.isInteger(id) && id > 0 ? id : null;
}

function defaultToInputValue(field: FormField): unknown {
  const value = field.defaultValue;
  if (field.type === 'switch') {
    return value === true;
  }
  if (field.type === 'checkbox' || field.type === 'multiSelect') {
    return Array.isArray(value) ? [...value] : [];
  }
  if (field.type === 'number') {
    return typeof value === 'number' ? value : undefined;
  }
  if (value === null || value === undefined) {
    return undefined;
  }
  if (Array.isArray(value)) {
    return value.join(',');
  }
  return value;
}

/** 重置表单：新增模式回到字段默认值；编辑模式重新从记录填充（仅可见字段） */
function resetValues(): void {
  if (!form.value) return;
  for (const field of visibleFields.value) {
    values[field.name] = defaultToInputValue(field);
  }
  savedTip.value = '';
}

function fillFromRecord(record: Record<string, unknown>): void {
  if (!form.value) return;
  for (const field of visibleFields.value) {
    const raw = record[field.name];
    if (field.type === 'switch') {
      values[field.name] = raw === true;
    } else if (field.type === 'checkbox' || field.type === 'multiSelect') {
      values[field.name] = Array.isArray(raw) ? [...(raw as string[])] : [];
    } else if (field.type === 'number') {
      values[field.name] = typeof raw === 'number' ? raw : undefined;
    } else {
      values[field.name] = raw === null || raw === undefined ? undefined : raw;
    }
  }
}

async function load(): Promise<void> {
  loading.value = true;
  loadError.value = '';
  errorMessage.value = '';
  savedTip.value = '';
  try {
    if (!formId.value) {
      throw new Error('该菜单未绑定目标表单');
    }
    const loadedForm = await fetchForm(formId.value);
    form.value = loadedForm;
    resetValues();
    const targetRecordId = routeRecordId();
    recordId.value = null;
    if (targetRecordId !== null) {
      try {
        const record = await fetchRecord(formId.value, targetRecordId);
        fillFromRecord(record);
        recordId.value = targetRecordId;
      } catch (error) {
        errorMessage.value = error instanceof ApiError ? error.message : '记录加载失败';
      }
    }
  } catch (error) {
    loadError.value = error instanceof ApiError || error instanceof Error ? error.message : '表单加载失败，请稍后重试';
  } finally {
    loading.value = false;
  }
}

onMounted(() => {
  void load();
});

function buildPayload(): Record<string, unknown> {
  const payload: Record<string, unknown> = {};
  for (const field of visibleFields.value) {
    const raw = values[field.name];
    if (field.type === 'checkbox' || field.type === 'multiSelect') {
      payload[field.name] = Array.isArray(raw) ? raw : [];
    } else if (field.type === 'switch') {
      payload[field.name] = Boolean(raw);
    } else if (field.type === 'number') {
      payload[field.name] = typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
    } else if (raw === undefined || raw === null || raw === '') {
      payload[field.name] = null;
    } else {
      payload[field.name] = raw;
    }
  }
  return payload;
}

async function handleSubmit(): Promise<void> {
  if (!form.value || !formId.value || saving.value) return;
  errorMessage.value = '';
  savedTip.value = '';
  if (formRef.value) {
    const valid = await formRef.value.validate().catch(() => false);
    if (!valid) return;
  }
  saving.value = true;
  try {
    const payload = buildPayload();
    const saved = recordId.value
      ? await updateRecord(formId.value, recordId.value, payload)
      : await createRecord(formId.value, payload);
    recordId.value = saved.id;
    savedTip.value = `保存成功（记录 ID：${saved.id}）`;
    ElMessage.success('保存成功');
  } catch (error) {
    errorMessage.value = error instanceof ApiError || error instanceof Error ? error.message : '保存失败，请稍后重试';
  } finally {
    saving.value = false;
  }
}

function handleReset(): void {
  resetValues();
  formRef.value?.validate().catch(() => undefined);
}
</script>

<template>
  <div class="form-runtime" data-testid="form-runtime-view" :data-form-id="formId ?? ''">
    <div v-if="loading" class="runtime-loading" data-testid="runtime-loading">加载中…</div>
    <div v-else-if="loadError" class="runtime-load-error" data-testid="runtime-load-error">
      <p>{{ loadError }}</p>
      <el-button size="small" type="primary" @click="load">重新加载</el-button>
    </div>
    <template v-else-if="form">
      <header class="runtime-header">
        <strong class="runtime-form-name" data-testid="runtime-form-name">{{ form.name }}</strong>
        <el-tag size="small" :type="recordId ? 'warning' : 'success'" data-testid="runtime-mode">
          {{ recordId ? '编辑记录' : '新增记录' }}
        </el-tag>
        <span v-if="recordId" class="runtime-record-id" data-testid="runtime-record-id">记录 ID：{{ recordId }}</span>
      </header>

      <el-alert
        v-if="errorMessage"
        :title="errorMessage"
        type="error"
        show-icon
        :closable="false"
        class="runtime-alert"
        data-testid="runtime-form-error"
      />
      <el-alert
        v-if="savedTip"
        :title="savedTip"
        type="success"
        show-icon
        :closable="false"
        class="runtime-alert"
        data-testid="runtime-save-success"
      />

      <el-form
        ref="formRef"
        :model="values"
        :rules="formRules"
        label-position="top"
        class="runtime-form"
        data-testid="form-runtime-form"
        @submit.prevent="handleSubmit"
      >
        <RuntimeLayoutNode
          v-for="(node, index) in form.layout"
          :key="index"
          :node="node"
          :fields="fieldMap"
          :values="values"
        />
        <div class="runtime-actions">
          <el-button type="primary" :loading="saving" data-testid="runtime-submit" @click="handleSubmit">
            保存
          </el-button>
          <el-button data-testid="runtime-reset" @click="handleReset">重置</el-button>
        </div>
      </el-form>
    </template>
  </div>
</template>

<style scoped>
.form-runtime {
  padding: 14px 18px 22px;
  user-select: text;
}

.runtime-loading,
.runtime-load-error {
  padding: 24px 8px;
  font-size: 13px;
  color: #475569;
}

.runtime-load-error p {
  margin: 0 0 10px;
  color: #b91c1c;
}

.runtime-header {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 12px;
}

.runtime-form-name {
  font-size: 15px;
  color: #0f172a;
}

.runtime-record-id {
  font-size: 12px;
  color: #64748b;
}

.runtime-alert {
  margin-bottom: 12px;
}

.runtime-form {
  max-width: 760px;
}

.runtime-actions {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-top: 8px;
}
</style>
