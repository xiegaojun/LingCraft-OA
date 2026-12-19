<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import { useRoute } from 'vue-router';
import { ElMessage } from 'element-plus';
import {
  createRecord,
  fetchForm,
  fetchFormDeptOptions,
  fetchFormRecordOptions,
  fetchFormRoleOptions,
  fetchFormUserOptionData,
  fetchRecord,
  updateRecord,
} from '@/api/forms';
import { fetchBoundFlows, submitApproval } from '@/api/flows';
import { ApiError } from '@/api/http';
import { useAuthStore } from '@/stores/auth';
import { ROOT_TAB_ID, useDesktopStore } from '@/stores/desktop';
import {
  isBusinessFieldType,
  type BoundFlowOption,
  type FormField,
  type FormItem,
  type FormRelationRecordOption,
  type MenuItem,
} from '@/types/api';
import { recordFlowStatusLabel } from '@/views/flow/flow-format';
import RuntimeLayoutNode from './RuntimeLayoutNode.vue';
import { createEmptyRuntimeOptions, type RuntimeFieldOptions } from './runtime-options';

/**
 * 表单运行时页面：按菜单绑定的目标表单渲染录入界面（新增录入；路由带 recordId 或标签参数带 recordId 时为编辑）。
 * 输入控件统一使用 Element Plus；窗口刷新会清空子标签重挂根标签并重置表单数据。
 * 写记录（新增/更新）请求头必须携带 X-Menu-Id 指定操作入口菜单：表单菜单窗口（根标签）用当前表单菜单 id，
 * 由视图运行时打开的表单子标签（标签参数带 permissionMenuId）用打开它的视图菜单 id；
 * 保存/提交审批成功后通过标签上下文（completeTab）自动关闭对应子标签（根标签不关闭）并通知同窗口父列表刷新。
 * 提交审批：已保存记录且表单绑定流程时，且当前窗口菜单具备 menu:<menuId>:submit 按钮权限（admin 始终具备）
 * 才显示「提交审批」（多流程时可选择其一），请求头携带表单菜单 X-Menu-Id 校验 menu:<menuId>:submit 按钮权限；
 * 审批期间（flowStatus = pending）表单字段只读；
 * 记录被驳回（rejected）或已撤回（withdrawn）时可继续编辑并重新提交审批（创建新流程实例）。
 */
const props = defineProps<{
  menu: MenuItem;
  /** 标签参数指定的记录 id：null 为新增；undefined 时回退读取路由 query.recordId */
  recordId?: number | null;
  /** 发起操作的视图菜单 id（按钮权限校验用 X-Menu-Id）；为空时写记录不携带该请求头 */
  permissionMenuId?: number | null;
  /** 所属窗口的菜单 id（标签上下文内事件按窗口隔离；缺省用当前菜单 id） */
  windowMenuId?: number;
  /** 承载本页面的标签页 id（根标签不可关闭；缺省视为根标签） */
  tabId?: string;
}>();

const route = useRoute();
const auth = useAuthStore();
const desktop = useDesktopStore();

const loading = ref(true);
const loadError = ref('');
const errorMessage = ref('');
const savedTip = ref('');
const saving = ref(false);
const form = ref<FormItem | null>(null);
const activeRecordId = ref<number | null>(null);
const values = reactive<Record<string, unknown>>({});
const formRef = ref<{ validate: () => Promise<boolean> } | null>(null);
/** 业务组件候选项（用户/部门树/关联表单记录），按表单字段按需加载 */
const options = reactive<RuntimeFieldOptions>(createEmptyRuntimeOptions());
/** 业务组件回显名称：记录响应中的 <列名>Name（用户/部门）或 <列名>Title（关联表单） */
const displays = reactive<Record<string, string | null>>({});
/** 表单绑定的可用流程（提交审批选择用；含发起人自选节点） */
const boundFlows = ref<BoundFlowOption[]>([]);
/** 多流程时选择的流程 id */
const selectedFlowId = ref<number | null>(null);
/** 发起人自选节点的选人结果：{ [nodeId]: userId[] } */
const approverSelections = reactive<Record<string, number[]>>({});
/** 当前记录的流程状态：none / pending / approved / rejected / withdrawn；仅 pending 时表单只读 */
const activeFlowStatus = ref('none');
const activeFlowInstanceId = ref<number | null>(null);
const submittingApproval = ref(false);

/** 表单状态标签颜色：审批中警示、已通过成功、已驳回危险、已撤回中性 */
const flowStatusTagType = computed<'warning' | 'success' | 'danger' | 'info'>(() => {
  if (activeFlowStatus.value === 'pending') return 'warning';
  if (activeFlowStatus.value === 'approved') return 'success';
  if (activeFlowStatus.value === 'rejected') return 'danger';
  return 'info';
});
/** 记录被驳回或已撤回：可修改后重新提交审批 */
const canResubmitAfterReturn = computed(
  () =>
    activeRecordId.value !== null && (activeFlowStatus.value === 'rejected' || activeFlowStatus.value === 'withdrawn'),
);

/** 当前待提交的流程（单流程自动选中；多流程取下拉所选） */
const selectedFlow = computed<BoundFlowOption | null>(() => {
  if (boundFlows.value.length === 1) return boundFlows.value[0];
  return boundFlows.value.find((flow) => flow.id === selectedFlowId.value) ?? null;
});

/** 待提交流程中的「发起人自选」审批节点（提交前需为每个节点选择审批人） */
const initiatorSelectNodes = computed(() => selectedFlow.value?.initiatorSelectNodes ?? []);

const formId = computed(() => {
  const parsed = Number(props.menu.target);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
});

/** 审批期间（pending）表单字段只读：禁用输入、隐藏保存/重置与提交审批 */
const isReadOnly = computed(() => activeFlowStatus.value === 'pending');

/** 提交审批时携带的菜单 id（表单菜单运行时为菜单 id；非真实菜单窗口时不带） */
const submitMenuId = computed<number | undefined>(() => (props.menu.id > 0 ? props.menu.id : undefined));

/** 写记录（新增/更新）请求头 X-Menu-Id：视图打开的表单子标签用视图菜单 id，否则用当前表单菜单 id */
const actionMenuId = computed<number | null>(() => {
  const permissionMenuId = props.permissionMenuId;
  if (typeof permissionMenuId === 'number' && Number.isInteger(permissionMenuId) && permissionMenuId > 0) {
    return permissionMenuId;
  }
  return props.menu.id > 0 ? props.menu.id : null;
});

/**
 * 「提交审批」按钮显隐：按当前窗口菜单 id 计算按钮权限码 menu:<menuId>:submit（auth store 中 admin 始终为真）；
 * 无该按钮权限时不显示提交审批按钮（表单菜单默认生成 submit 按钮；视图打开的表单子标签无表单菜单提交上下文，非 admin 不显示）。
 */
const canSubmitApproval = computed<boolean>(() => auth.hasButton(`menu:${props.menu.id}:submit`));

/** 所属窗口菜单 id 与标签页 id：用于标签上下文内关闭自身并通知同窗口父列表刷新 */
const tabContext = computed(() => ({
  menuId: props.windowMenuId ?? props.menu.id,
  tabId: props.tabId ?? ROOT_TAB_ID,
}));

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
    if (!field.required || field.type === 'serial') continue;
    const optionLike = [
      'radio',
      'checkbox',
      'select',
      'multiSelect',
      'date',
      'datetime',
      'userSelect',
      'deptSelect',
      'userPicker',
      'deptPicker',
      'rolePicker',
      'relation',
    ].includes(field.type);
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

function targetRecordId(): number | null {
  if (props.recordId !== undefined) {
    return typeof props.recordId === 'number' && Number.isInteger(props.recordId) && props.recordId > 0
      ? props.recordId
      : null;
  }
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
  if (isBusinessFieldType(field.type)) {
    return undefined;
  }
  if (field.type === 'switch') {
    return value === true;
  }
  if (field.type === 'checkbox' || field.type === 'multiSelect') {
    return Array.isArray(value) ? [...value] : [];
  }
  if (field.type === 'userPicker' || field.type === 'deptPicker') {
    return field.multiple ? [] : undefined;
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
  for (const key of Object.keys(displays)) {
    delete displays[key];
  }
  savedTip.value = '';
}

function fillFromRecord(record: Record<string, unknown>): void {
  if (!form.value) return;
  for (const field of visibleFields.value) {
    const raw = record[field.name];
    if (field.type === 'userSelect' || field.type === 'deptSelect' || field.type === 'relation') {
      values[field.name] = typeof raw === 'number' && raw > 0 ? raw : undefined;
      const displayKey = field.type === 'relation' ? `${field.name}Title` : `${field.name}Name`;
      const display = record[displayKey];
      displays[field.name] = typeof display === 'string' && display !== '' ? display : null;
    } else if (field.type === 'userPicker' || field.type === 'deptPicker' || field.type === 'rolePicker') {
      const multiple = field.type === 'rolePicker' || field.multiple === true;
      if (multiple) {
        values[field.name] = Array.isArray(raw)
          ? raw.map((item) => Number(item)).filter((id) => Number.isInteger(id) && id > 0)
          : [];
        const names = record[`${field.name}Names`];
        displays[field.name] =
          Array.isArray(names) && names.length > 0 ? names.map((name) => String(name)).join('、') : null;
      } else {
        values[field.name] = typeof raw === 'number' && raw > 0 ? raw : undefined;
        const display = record[`${field.name}Name`];
        displays[field.name] = typeof display === 'string' && display !== '' ? display : null;
      }
    } else if (field.type === 'serial') {
      values[field.name] = typeof raw === 'string' && raw !== '' ? raw : undefined;
    } else if (field.type === 'switch') {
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

/** 按表单中的业务组件字段加载运行时候选项：启用用户、部门树、角色列表、关联表单目标记录 */
async function loadOptions(loadedForm: FormItem): Promise<void> {
  const fields = loadedForm.fields.filter((field) => !field.hidden);
  const hasUser = fields.some((field) => field.type === 'userSelect' || field.type === 'userPicker');
  // 绑定流程含「发起人自选」节点时，提交审批前需要启用用户候选项选人
  const needsApproverUsers = boundFlows.value.some((flow) => flow.initiatorSelectNodes.length > 0);
  const hasDept = fields.some((field) => field.type === 'deptSelect' || field.type === 'deptPicker');
  const hasRole = fields.some((field) => field.type === 'rolePicker');
  const relationFields = fields.filter(
    (field) => field.type === 'relation' && typeof field.targetFormId === 'number' && field.targetFormId > 0,
  );
  const [userData, depts, roles, ...relationLists] = await Promise.all([
    hasUser || needsApproverUsers ? fetchFormUserOptionData() : Promise.resolve({ users: [], userTree: [] }),
    hasDept ? fetchFormDeptOptions() : Promise.resolve([]),
    hasRole ? fetchFormRoleOptions() : Promise.resolve([]),
    ...relationFields.map((field) => fetchFormRecordOptions(field.targetFormId as number)),
  ]);
  options.users = userData.users;
  options.userTree = userData.userTree;
  options.depts = depts;
  options.roles = roles;
  options.relations = {};
  relationFields.forEach((field, index) => {
    options.relations[field.name] = relationLists[index] as FormRelationRecordOption[];
  });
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
    activeFlowStatus.value = 'none';
    activeFlowInstanceId.value = null;
    try {
      boundFlows.value = await fetchBoundFlows(formId.value);
      selectedFlowId.value = boundFlows.value.length === 1 ? boundFlows.value[0].id : null;
    } catch {
      boundFlows.value = [];
    }
    try {
      await loadOptions(loadedForm);
    } catch (error) {
      errorMessage.value = error instanceof ApiError || error instanceof Error ? error.message : '选项加载失败';
    }
    const requestedRecordId = targetRecordId();
    activeRecordId.value = null;
    if (requestedRecordId !== null) {
      try {
        const record = await fetchRecord(formId.value, requestedRecordId);
        fillFromRecord(record);
        activeRecordId.value = requestedRecordId;
        activeFlowStatus.value = typeof record.flowStatus === 'string' ? record.flowStatus : 'none';
        activeFlowInstanceId.value = record.flowInstanceId ?? null;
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
    if (field.type === 'serial') {
      // 流水号由后端生成/维护，不随提交发送
      continue;
    } else if (field.type === 'userSelect' || field.type === 'deptSelect' || field.type === 'relation') {
      payload[field.name] = typeof raw === 'number' && raw > 0 ? raw : null;
    } else if (field.type === 'userPicker' || field.type === 'deptPicker' || field.type === 'rolePicker') {
      if (field.type === 'rolePicker' || field.multiple === true) {
        payload[field.name] = Array.isArray(raw) ? [...raw] : [];
      } else {
        payload[field.name] = typeof raw === 'number' && raw > 0 ? raw : null;
      }
    } else if (field.type === 'checkbox' || field.type === 'multiSelect') {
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
    const actionOptions = actionMenuId.value !== null ? { menuId: actionMenuId.value } : undefined;
    const saved = activeRecordId.value
      ? await updateRecord(formId.value, activeRecordId.value, payload, actionOptions)
      : await createRecord(formId.value, payload, actionOptions);
    activeRecordId.value = saved.id;
    activeFlowStatus.value = saved.flowStatus;
    activeFlowInstanceId.value = saved.flowInstanceId;
    // 以保存后的记录回填：流水号生成结果与业务组件回显名称（<列名>Name / <列名>Title）立即生效
    fillFromRecord(saved as Record<string, unknown>);
    savedTip.value = `保存成功（记录 ID：${saved.id}）`;
    ElMessage.success('保存成功');
    // 标签上下文内联动：关闭对应子标签（根标签不关闭）并通知同窗口父列表刷新（同一表单的数据变更）
    desktop.completeTab(tabContext.value.menuId, tabContext.value.tabId, {
      formId: formId.value,
      recordId: saved.id,
    });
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

/** 提交审批：创建流程实例并回写记录 flow_status = pending、flow_instance_id；提交后表单只读 */
async function handleSubmitApproval(): Promise<void> {
  if (!formId.value || activeRecordId.value === null || submittingApproval.value) return;
  errorMessage.value = '';
  savedTip.value = '';
  const flowId = boundFlows.value.length > 1 ? selectedFlowId.value : (boundFlows.value[0]?.id ?? null);
  if (flowId === null) {
    errorMessage.value = '请选择要提交的流程';
    return;
  }
  // 发起人自选节点：提交前必须为每个节点选择至少一名审批人
  const approverSelectionsPayload: Record<string, number[]> = {};
  for (const node of initiatorSelectNodes.value) {
    const ids = (approverSelections[node.nodeId] ?? []).filter((id) => Number.isInteger(id) && id > 0);
    if (ids.length === 0) {
      errorMessage.value = `审批节点「${node.nodeName}」为发起人自选，请选择审批人`;
      return;
    }
    approverSelectionsPayload[node.nodeId] = ids;
  }
  submittingApproval.value = true;
  try {
    const instance = await submitApproval(formId.value, activeRecordId.value, {
      flowId,
      menuId: submitMenuId.value ?? null,
      approverSelections: initiatorSelectNodes.value.length > 0 ? approverSelectionsPayload : undefined,
    });
    activeFlowStatus.value = 'pending';
    activeFlowInstanceId.value = instance.id;
    savedTip.value = `已提交审批（流程实例 ID：${instance.id}）`;
    ElMessage.success('已提交审批');
    // 标签上下文内联动：关闭对应子标签（根标签不关闭）并通知同窗口父列表刷新
    desktop.completeTab(tabContext.value.menuId, tabContext.value.tabId, {
      formId: formId.value,
      recordId: activeRecordId.value,
    });
  } catch (error) {
    errorMessage.value =
      error instanceof ApiError || error instanceof Error ? error.message : '提交审批失败，请稍后重试';
  } finally {
    submittingApproval.value = false;
  }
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
        <el-tag size="small" :type="activeRecordId ? 'warning' : 'success'" data-testid="runtime-mode">
          {{ activeRecordId ? '编辑记录' : '新增记录' }}
        </el-tag>
        <span v-if="activeRecordId" class="runtime-record-id" data-testid="runtime-record-id"
          >记录 ID：{{ activeRecordId }}</span
        >
        <el-tag
          v-if="activeRecordId && activeFlowStatus !== 'none'"
          size="small"
          :type="flowStatusTagType"
          data-testid="runtime-flow-status"
          :data-flow-status="activeFlowStatus"
        >
          {{ recordFlowStatusLabel(activeFlowStatus) }}
        </el-tag>
        <span v-if="activeFlowInstanceId" class="runtime-record-id" data-testid="runtime-flow-instance-id">
          流程实例 ID：{{ activeFlowInstanceId }}
        </span>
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
      <el-alert
        v-if="isReadOnly"
        title="记录正在审批中，表单字段只读，审批通过后可继续编辑"
        type="warning"
        show-icon
        :closable="false"
        class="runtime-alert"
        data-testid="runtime-readonly-tip"
      />
      <el-alert
        v-if="canResubmitAfterReturn"
        :title="
          activeFlowStatus === 'rejected'
            ? '审批已被驳回，可修改表单后重新提交审批'
            : '审批已撤回，可修改表单后重新提交审批'
        "
        type="info"
        show-icon
        :closable="false"
        class="runtime-alert"
        data-testid="runtime-resubmit-tip"
      />

      <el-form
        ref="formRef"
        :model="values"
        :rules="formRules"
        :disabled="isReadOnly"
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
          :options="options"
          :displays="displays"
        />
        <div class="runtime-actions">
          <template v-if="!isReadOnly">
            <el-button type="primary" :loading="saving" data-testid="runtime-submit" @click="handleSubmit">
              保存
            </el-button>
            <el-button data-testid="runtime-reset" @click="handleReset">重置</el-button>
          </template>
          <template v-if="!isReadOnly && activeRecordId !== null && boundFlows.length > 0 && canSubmitApproval">
            <el-select
              v-if="boundFlows.length > 1"
              v-model="selectedFlowId"
              class="runtime-flow-select"
              size="default"
              placeholder="选择流程"
              data-testid="runtime-flow-select"
            >
              <el-option v-for="flow in boundFlows" :key="flow.id" :label="flow.name" :value="flow.id" />
            </el-select>
            <template v-for="node in initiatorSelectNodes" :key="node.nodeId">
              <el-select
                v-model="approverSelections[node.nodeId]"
                class="runtime-approver-select"
                size="default"
                multiple
                filterable
                collapse-tags
                collapse-tags-tooltip
                :placeholder="`为「${node.nodeName}」选择审批人`"
                :data-testid="`runtime-approver-select-${node.nodeId}`"
              >
                <el-option v-for="user in options.users" :key="user.id" :label="user.name" :value="user.id" />
              </el-select>
            </template>
            <el-button
              type="warning"
              :loading="submittingApproval"
              data-testid="runtime-submit-approval"
              @click="handleSubmitApproval"
            >
              提交审批
            </el-button>
          </template>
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
  color: var(--lc-text-muted);
}

.runtime-load-error p {
  margin: 0 0 10px;
  color: var(--lc-danger);
}

.runtime-header {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 12px;
}

.runtime-form-name {
  font-size: 15px;
  color: var(--lc-text);
}

.runtime-record-id {
  font-size: 12px;
  color: var(--lc-text-muted);
}

.runtime-alert {
  margin-bottom: 12px;
}

.runtime-form {
  max-width: 760px;
  padding: 16px 18px 18px;
  border: 1px solid var(--lc-border);
  border-radius: var(--lc-radius-lg);
  background: var(--lc-surface);
}

.runtime-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  margin-top: 8px;
}

.runtime-flow-select {
  width: 180px;
}

.runtime-approver-select {
  width: 220px;
}
</style>
