<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue';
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
import { fetchButtonCatalog } from '@/api/buttons';
import { ApiError } from '@/api/http';
import MenuIcon from '@/components/MenuIcon.vue';
import { useAuthStore } from '@/stores/auth';
import { ROOT_TAB_ID, useDesktopStore } from '@/stores/desktop';
import {
  isBusinessFieldType,
  type BoundFlowOption,
  type ButtonItem,
  type FormButtonLayoutNode,
  type FormButtonStyle,
  type FormField,
  type FormItem,
  type FormRecordItem,
  type FormRelationRecordOption,
  type FormSettings,
  type MenuItem,
} from '@/types/api';
import { recordFlowStatusLabel } from '@/views/flow/flow-format';
import { executeUserScript } from '@/utils/script-runner';
import { evaluateFormula } from '@/utils/formula';
import { isFieldDisabledByControl, isFieldHiddenByControl } from './field-control';
import { ROW_TABLE_FIELD_TYPES } from './form-schema';
import RuntimeLayoutNode from './RuntimeLayoutNode.vue';
import {
  collectFooterButtonNodes,
  menuButtonCode,
  resolveButtonDisplay,
  standardButtonActionOf,
  type RuntimeButtonDisplay,
} from './form-buttons';
import { buildFormScriptApi, buildFormScriptCtx } from './form-script-api';
import { resolveActionMenuId } from './action-menu-context';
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
  /** 提交审批使用的表单菜单 id（工作台草稿子标签携带）：提交审批 X-Menu-Id 与 submit 按钮权限校验用 */
  submitMenuId?: number | null;
  /** 所属窗口的菜单 id（标签上下文内事件按窗口隔离；缺省用当前菜单 id） */
  windowMenuId?: number;
  /** 承载本页面的标签页 id（根标签不可关闭；缺省视为根标签） */
  tabId?: string;
  /** 只读查看模式（视图「查看」行操作）：禁用输入并隐藏保存/重置/提交/脚本动作按钮 */
  readOnly?: boolean;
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

/** 表单级配置（标签位置/宽度、尺寸、必填星号、提交/重置按钮、表单事件）；历史数据缺失时按默认值 */
const formSettings = computed<FormSettings>(() => {
  const stored = form.value?.settings;
  return {
    labelPosition: stored?.labelPosition ?? 'top',
    labelWidth: stored?.labelWidth ?? '',
    size: stored?.size ?? 'default',
    hideRequiredAsterisk: stored?.hideRequiredAsterisk ?? false,
    submitButton: { visible: stored?.submitButton?.visible ?? true, text: stored?.submitButton?.text ?? '' },
    resetButton: { visible: stored?.resetButton?.visible ?? true, text: stored?.resetButton?.text ?? '' },
    events: stored?.events,
  };
});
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
/** 全局按钮目录按 id 索引（按钮业务组件按按钮定义解析名称/图标/类型/脚本；加载失败时不渲染按钮节点） */
const buttonCatalog = ref<Record<number, ButtonItem>>({});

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

/** 审批期间（pending）或视图「查看」只读模式：禁用输入、隐藏保存/重置与提交审批 */
const isReadOnly = computed(() => activeFlowStatus.value === 'pending' || props.readOnly === true);
/** 记录模式标签：查看（只读）/ 编辑 / 新增 */
const runtimeModeLabel = computed(() => {
  if (props.readOnly === true) return '查看记录';
  return activeRecordId.value ? '编辑记录' : '新增记录';
});
/** 启用草稿：显示「保存草稿」按钮（跳过前端必填校验，后端以 draft 参数保存 flow_status=none 记录） */
const draftEnabled = computed(() => form.value?.draftEnabled === true);
/** 合并保存与提交：隐藏单独「保存」按钮，提交按钮一步保存并发起审批 */
const mergeSaveSubmit = computed(() => form.value?.mergeSaveSubmit === true);

/**
 * 提交审批时携带的菜单 id：显式标签参数 submitMenuId（工作台草稿子标签）优先；表单菜单运行时为菜单 id；
 * 非真实菜单窗口（如视图打开的表单子标签）不带。
 */
const effectiveSubmitMenuId = computed<number | undefined>(() => {
  const explicit = props.submitMenuId;
  if (typeof explicit === 'number' && Number.isInteger(explicit) && explicit > 0) {
    return explicit;
  }
  return props.menu.id > 0 ? props.menu.id : undefined;
});

/** 写记录（新增/更新）请求头 X-Menu-Id：视图打开的表单子标签用视图菜单 id，否则用当前表单菜单 id */
const actionMenuId = computed<number | null>(() => {
  const permissionMenuId = props.permissionMenuId;
  if (typeof permissionMenuId === 'number' && Number.isInteger(permissionMenuId) && permissionMenuId > 0) {
    return permissionMenuId;
  }
  return props.menu.id > 0 ? props.menu.id : null;
});

/**
 * 「提交审批」按钮显隐：按有效提交菜单 id 计算按钮权限码 menu:<menuId>:submit（auth store 中 admin 始终为真）；
 * 无 submit 菜单上下文时仅超管可提交（后端 admin 绕过 X-Menu-Id 校验）；无该按钮权限时不显示提交审批按钮。
 */
const canSubmitApproval = computed<boolean>(() => {
  const menuId = effectiveSubmitMenuId.value;
  if (menuId === undefined) {
    return auth.user?.isSuperAdmin === true;
  }
  return auth.hasButton(menuButtonCode(menuId, 'submit'));
});

/** 所属窗口菜单 id 与标签页 id：用于标签上下文内关闭自身并通知同窗口父列表刷新 */
const tabContext = computed(() => ({
  menuId: props.windowMenuId ?? props.menu.id,
  tabId: props.tabId ?? ROOT_TAB_ID,
}));

/** 按钮有效权限码所属窗口菜单 id（标准按钮 menu:<menuId>:<action>；与 X-Menu-Id 上下文一致） */
const renderMenuId = computed<number>(() => props.windowMenuId ?? props.menu.id);

/** 表单底部位置（formFooter）的按钮布局节点及其运行时展示（无权限/定义隐藏时过滤） */
const footerButtonEntries = computed<Array<{ node: FormButtonLayoutNode; display: RuntimeButtonDisplay }>>(() => {
  const nodes = collectFooterButtonNodes(form.value?.layout ?? []);
  const entries: Array<{ node: FormButtonLayoutNode; display: RuntimeButtonDisplay }> = [];
  for (const node of nodes) {
    const display = resolveButtonDisplay(node, buttonCatalog.value, renderMenuId.value, (code) => auth.hasButton(code));
    if (display) {
      entries.push({ node, display });
    }
  }
  return entries;
});

function elButtonType(style: FormButtonStyle): 'primary' | 'success' | 'warning' | 'danger' | 'info' | undefined {
  return style === 'default' ? undefined : style;
}

interface RuntimeActionEntry {
  key: string;
  action: string | null;
  testId: string;
  label: string;
  icon: string;
  style: FormButtonStyle;
  custom: boolean;
  buttonId: number;
  script: string | null;
}

/**
 * 表单按钮配置 → 运行时动作按钮（按配置排序；过滤定义/本地隐藏、按权限、草稿与合并保存提交开关协调）：
 * 标准按钮走内置语义（save/saveDraft/submit），自定义按钮按定义权限码显示并执行其 JS 脚本；
 * 合并保存与提交开启时隐藏单独保存按钮；启用草稿开启时才显示保存草稿。
 */
const actionEntries = computed<RuntimeActionEntry[]>(() => {
  const formValue = form.value;
  if (!formValue) return [];
  const configs = [...(formValue.buttons ?? [])].sort((a, b) => a.sort - b.sort);
  const entries: RuntimeActionEntry[] = [];
  for (const config of configs) {
    const def = buttonCatalog.value[config.buttonId];
    if (!def || def.visible === false || config.visible === false) continue;
    const icon = config.icon || def.icon || '';
    if (def.type === 'custom') {
      if (!auth.hasButton(def.code)) continue;
      entries.push({
        key: `custom:${def.id}`,
        action: null,
        testId: `runtime-action-button-${def.id}`,
        label: config.label || def.name,
        icon,
        style: 'default',
        custom: true,
        buttonId: def.id,
        script: def.script ?? null,
      });
      continue;
    }
    const action = standardButtonActionOf(def);
    if (action === 'save') {
      if (mergeSaveSubmit.value || formSettings.value.submitButton.visible === false) continue;
      entries.push({
        key: 'save',
        action,
        testId: 'runtime-submit',
        label: formSettings.value.submitButton.text || config.label || def.name,
        icon,
        style: 'primary',
        custom: false,
        buttonId: def.id,
        script: null,
      });
    } else if (action === 'saveDraft') {
      if (!draftEnabled.value) continue;
      entries.push({
        key: 'saveDraft',
        action,
        testId: 'runtime-save-draft',
        label: config.label || def.name,
        icon,
        style: 'default',
        custom: false,
        buttonId: def.id,
        script: null,
      });
    } else if (action === 'submit') {
      if (!showApprovalControls.value) continue;
      entries.push({
        key: 'submit',
        action,
        testId: 'runtime-submit-approval',
        label:
          (mergeSaveSubmit.value && formSettings.value.submitButton.text) ||
          config.label ||
          (mergeSaveSubmit.value ? def.name : '提交审批'),
        icon,
        style: 'warning',
        custom: false,
        buttonId: def.id,
        script: null,
      });
    }
  }
  return entries;
});

const actionEntriesBeforeSubmit = computed(() => actionEntries.value.filter((entry) => entry.action !== 'submit'));
const submitActionEntry = computed(() => actionEntries.value.find((entry) => entry.action === 'submit') ?? null);

async function handleActionEntryClick(entry: RuntimeActionEntry): Promise<void> {
  if (entry.custom) {
    if (entry.script && entry.script.trim()) {
      await runScript(entry.script, `按钮「${entry.label}」`);
    }
    return;
  }
  if (entry.action === 'save') {
    await handleSubmit();
  } else if (entry.action === 'saveDraft') {
    await handleSaveDraft();
  } else if (entry.action === 'submit') {
    await handleSubmitWithApproval();
  }
}

/** 可见字段（排除隐藏/停用字段）：运行时不显示、不接受输入；历史数据仍保留在后端 */
const visibleFields = computed<FormField[]>(() => (form.value?.fields ?? []).filter((field) => !field.hidden));

const fieldMap = computed<Record<string, FormField>>(() => {
  const map: Record<string, FormField> = {};
  for (const field of visibleFields.value) {
    map[field.name] = field;
  }
  return map;
});

/** 必填校验 + 组件校验规则（前端提示；最终以后端应用层校验为准；隐藏字段与联动隐藏字段不参与校验） */
const CHANGE_TRIGGER_TYPES = new Set([
  'radio',
  'checkbox',
  'select',
  'multiSelect',
  'segmented',
  'dataSelect',
  'dataTable',
  'rate',
  'slider',
  'colorPicker',
  'date',
  'datetime',
  'time',
  'dateRange',
  'timeRange',
  'cascader',
  'city',
  'tdtMap',
  'transfer',
  'tree',
  'treeSelect',
  'upload',
  'richText',
  'signaturePad',
  'userSelect',
  'deptSelect',
  'userPicker',
  'deptPicker',
  'rolePicker',
  'relation',
]);

const formRules = computed<Record<string, Array<Record<string, unknown>>>>(() => {
  const rules: Record<string, Array<Record<string, unknown>>> = {};
  for (const field of visibleFields.value) {
    if (
      field.type === 'serial' ||
      field.type === 'hidden' ||
      field.type === 'subform' ||
      field.type === 'autoId' ||
      ROW_TABLE_FIELD_TYPES.includes(field.type)
    ) {
      continue;
    }
    if (isFieldHiddenByControl(field, values as Record<string, unknown>)) continue;
    const entryRules: Array<Record<string, unknown>> = [];
    if (field.required) {
      const optionLike = CHANGE_TRIGGER_TYPES.has(field.type);
      entryRules.push({
        required: true,
        message: optionLike ? `请选择${field.label}` : `请输入${field.label}`,
        trigger: optionLike ? 'change' : 'blur',
      });
    }
    for (const rule of field.rules ?? []) {
      if (rule.type === 'minLength') {
        entryRules.push({
          min: Number(rule.value),
          message: rule.message || `长度不能少于 ${rule.value} 个字符`,
          trigger: 'blur',
        });
      } else if (rule.type === 'maxLength') {
        entryRules.push({
          max: Number(rule.value),
          message: rule.message || `长度不能超过 ${rule.value} 个字符`,
          trigger: 'blur',
        });
      } else {
        try {
          entryRules.push({
            pattern: new RegExp(String(rule.value)),
            message: rule.message || '格式不正确',
            trigger: 'blur',
          });
        } catch {
          // 非法正则（历史脏数据）不阻断运行时
        }
      }
    }
    if (entryRules.length > 0) {
      rules[field.name] = entryRules;
    }
  }
  return rules;
});

/** 字段联动显隐：control.show 不满足时隐藏（表单规则与保存入参同步跳过） */
function isFieldVisible(name: string): boolean {
  const field = fieldMap.value[name];
  if (!field) return false;
  return !isFieldHiddenByControl(field, values as Record<string, unknown>);
}

/** 字段禁用：只读（审批中）/计算字段/联动 control.disable 满足时禁用 */
function isFieldDisabled(name: string): boolean {
  const field = fieldMap.value[name];
  if (!field) return false;
  if (isReadOnly.value || field.computed || field.type === 'serial') return true;
  return isFieldDisabledByControl(field, values as Record<string, unknown>);
}

/** 计算字段：按公式（安全白名单求值器）随字段值变化重算，结果写回表单值 */
let recomputingComputed = false;

function coerceComputedValue(field: FormField, raw: unknown): unknown {
  switch (field.type) {
    case 'number':
    case 'rate':
    case 'slider': {
      const num = Number(raw);
      return Number.isFinite(num) ? num : undefined;
    }
    case 'switch':
      return Boolean(raw);
    case 'input':
    case 'textarea':
    case 'password':
    case 'colorPicker':
    case 'date':
    case 'datetime':
    case 'time':
    case 'radio':
    case 'select':
    case 'treeSelect':
    case 'hidden':
      return raw === undefined || raw === null ? undefined : String(raw);
    default:
      return raw;
  }
}

function recomputeComputedFields(): void {
  if (recomputingComputed) return;
  const computedFields = visibleFields.value.filter(
    (field) => typeof field.computed === 'string' && field.computed.trim() !== '',
  );
  if (computedFields.length === 0) return;
  recomputingComputed = true;
  try {
    const scope: Record<string, unknown> = { ...(values as Record<string, unknown>) };
    for (const field of computedFields) {
      const result = evaluateFormula(field.computed as string, scope);
      const next = coerceComputedValue(field, result);
      if (scope[field.name] !== next) {
        scope[field.name] = next;
        (values as Record<string, unknown>)[field.name] = next;
      }
    }
  } finally {
    recomputingComputed = false;
  }
}

watch(
  values,
  () => {
    recomputeComputedFields();
  },
  { deep: true },
);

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
  if (
    field.type === 'checkbox' ||
    field.type === 'multiSelect' ||
    field.type === 'transfer' ||
    field.type === 'tree' ||
    field.type === 'upload'
  ) {
    return Array.isArray(value) ? [...value] : [];
  }
  if (field.type === 'dateRange' || field.type === 'timeRange' || field.type === 'cascader') {
    return Array.isArray(value) && value.length > 0 ? [...value] : undefined;
  }
  if (field.type === 'userPicker' || field.type === 'deptPicker') {
    return field.multiple ? [] : undefined;
  }
  if (field.type === 'subform' || ROW_TABLE_FIELD_TYPES.includes(field.type)) {
    return [];
  }
  if (field.type === 'city' || field.type === 'tdtMap') {
    return undefined;
  }
  if (field.type === 'dataTable' || field.type === 'vxeTable') {
    return [];
  }
  if (field.type === 'dataSelect') {
    return field.multiple ? [] : undefined;
  }
  if (field.type === 'autoId') {
    // fcId 编号生成：新增记录时自动生成唯一编号（前缀可选）；编辑记录回显时由记录值覆盖
    const prefix = field.serialPrefix ? `${field.serialPrefix}-` : '';
    const suffix = Math.random().toString(36).slice(2, 6).toUpperCase();
    return `${prefix}${Date.now().toString(36).toUpperCase()}${suffix}`.slice(0, 64);
  }
  if (field.type === 'number' || field.type === 'rate' || field.type === 'slider') {
    return typeof value === 'number' || typeof value === 'string' ? value : undefined;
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
  recomputeComputedFields();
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
    } else if (field.type === 'city') {
      values[field.name] = Array.isArray(raw) && raw.length > 0 ? raw.map((item) => String(item)) : undefined;
    } else if (field.type === 'tdtMap') {
      values[field.name] =
        raw && typeof raw === 'object' && !Array.isArray(raw) ? { ...(raw as Record<string, unknown>) } : undefined;
    } else if (field.type === 'dataSelect') {
      if (field.multiple) {
        values[field.name] = Array.isArray(raw) ? raw.map((item) => String(item)) : [];
      } else {
        values[field.name] = typeof raw === 'string' && raw !== '' ? raw : undefined;
      }
    } else if (field.type === 'dataTable' || field.type === 'vxeTable') {
      values[field.name] = Array.isArray(raw)
        ? raw.filter((item): item is string | number => typeof item === 'string' || typeof item === 'number')
        : [];
    } else if (field.type === 'subform' || ROW_TABLE_FIELD_TYPES.includes(field.type)) {
      values[field.name] = Array.isArray(raw) ? cloneTableRows(raw) : [];
    } else if (field.type === 'switch') {
      values[field.name] = raw === true;
    } else if (field.type === 'checkbox' || field.type === 'multiSelect') {
      values[field.name] = Array.isArray(raw) ? [...(raw as string[])] : [];
    } else if (field.type === 'transfer' || field.type === 'tree') {
      values[field.name] = Array.isArray(raw) ? raw.map((item) => String(item)) : [];
    } else if (field.type === 'upload') {
      values[field.name] = Array.isArray(raw)
        ? raw
            .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
            .map((item) => ({ ...item }))
        : [];
    } else if (field.type === 'dateRange' || field.type === 'timeRange' || field.type === 'cascader') {
      values[field.name] = Array.isArray(raw) && raw.length > 0 ? [...raw] : undefined;
    } else if (field.type === 'number' || field.type === 'rate' || field.type === 'slider') {
      const numeric = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : NaN;
      values[field.name] = Number.isFinite(numeric) ? numeric : undefined;
    } else if (
      field.type === 'colorPicker' ||
      field.type === 'time' ||
      field.type === 'treeSelect' ||
      field.type === 'richText' ||
      field.type === 'signaturePad' ||
      field.type === 'password'
    ) {
      values[field.name] = typeof raw === 'string' && raw !== '' ? raw : undefined;
    } else {
      values[field.name] = raw === null || raw === undefined ? undefined : raw;
    }
  }
  recomputeComputedFields();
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
      const buttons = await fetchButtonCatalog();
      buttonCatalog.value = Object.fromEntries(buttons.map((button) => [button.id, button]));
    } catch {
      buttonCatalog.value = {};
    }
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

/** 表格表单行深拷贝（拷贝行对象与嵌套子表 nestedRows 数组，避免编辑污染记录回显） */
function cloneTableRows(raw: unknown[]): Array<Record<string, unknown>> {
  return raw.map((row) => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) {
      return {};
    }
    const source = row as Record<string, unknown>;
    const copy: Record<string, unknown> = { ...source };
    if (Array.isArray(source.nestedRows)) {
      copy.nestedRows = source.nestedRows.map((nested) =>
        nested && typeof nested === 'object' && !Array.isArray(nested)
          ? { ...(nested as Record<string, unknown>) }
          : {},
      );
    }
    return copy;
  });
}

function buildPayload(): Record<string, unknown> {
  const payload: Record<string, unknown> = {};
  for (const field of visibleFields.value) {
    const raw = values[field.name];
    if (field.type === 'serial') {
      // 流水号由后端生成/维护，不随提交发送
      continue;
    } else if (!isFieldVisible(field.name)) {
      // 联动隐藏字段不提交（必填校验与保存入参同步跳过）
      continue;
    } else if (field.type === 'subform' || ROW_TABLE_FIELD_TYPES.includes(field.type)) {
      let rows = Array.isArray(raw) ? cloneTableRows(raw) : [];
      if (field.type === 'infiniteTableForm') {
        // 无限行表格：去掉末尾的空白追加行，仅保存有内容的行
        const isEmptyRow = (row: Record<string, unknown>): boolean =>
          (field.subFields ?? []).every((sub) => {
            const value = row[sub.name];
            if (value === undefined || value === null || value === '') return true;
            return Array.isArray(value) && value.length === 0;
          });
        while (rows.length > 0 && isEmptyRow(rows[rows.length - 1])) {
          rows = rows.slice(0, -1);
        }
      }
      payload[field.name] = rows;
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
    } else if (field.type === 'transfer' || field.type === 'tree') {
      payload[field.name] = Array.isArray(raw) ? raw.map((item) => String(item)) : [];
    } else if (field.type === 'upload') {
      payload[field.name] = Array.isArray(raw) ? raw.map((item) => ({ ...(item as Record<string, unknown>) })) : [];
    } else if (field.type === 'dateRange' || field.type === 'timeRange' || field.type === 'cascader') {
      payload[field.name] = Array.isArray(raw) ? [...raw] : [];
    } else if (field.type === 'city') {
      payload[field.name] = Array.isArray(raw) ? [...raw] : [];
    } else if (field.type === 'tdtMap') {
      payload[field.name] = raw && typeof raw === 'object' ? { ...(raw as Record<string, unknown>) } : null;
    } else if (field.type === 'dataSelect') {
      if (field.multiple) {
        payload[field.name] = Array.isArray(raw) ? [...raw] : [];
      } else {
        payload[field.name] = typeof raw === 'string' && raw !== '' ? raw : null;
      }
    } else if (field.type === 'dataTable' || field.type === 'vxeTable') {
      payload[field.name] = Array.isArray(raw) ? [...raw] : [];
    } else if (field.type === 'switch') {
      payload[field.name] = Boolean(raw);
    } else if (field.type === 'number' || field.type === 'rate' || field.type === 'slider') {
      const numeric = typeof raw === 'number' ? raw : Number(raw);
      payload[field.name] =
        typeof raw !== 'undefined' && raw !== null && raw !== '' && Number.isFinite(numeric) ? numeric : null;
    } else if (raw === undefined || raw === null || raw === '') {
      payload[field.name] = null;
    } else {
      payload[field.name] = raw;
    }
  }
  return payload;
}

/**
 * 保存记录（新增或更新）：默认做前端必填校验；草稿（draft）跳过前端必填校验并按草稿提示。
 * 成功返回保存后的记录（供脚本 api.submit / api.saveDraft 返回），失败返回 undefined 并展示错误提示。
 */
async function handleSubmit(
  options: { validate?: boolean; draft?: boolean; completeTab?: boolean } = {},
): Promise<FormRecordItem | undefined> {
  if (!form.value || !formId.value || saving.value) return undefined;
  errorMessage.value = '';
  savedTip.value = '';
  if (options.validate !== false && formRef.value) {
    const valid = await formRef.value.validate().catch(() => false);
    if (!valid) return undefined;
  }
  saving.value = true;
  try {
    const payload = buildPayload();
    const draft = options.draft === true;
    const actionOptions =
      actionMenuId.value !== null || draft
        ? { menuId: actionMenuId.value ?? undefined, draft: draft || undefined }
        : undefined;
    const saved = activeRecordId.value
      ? await updateRecord(formId.value, activeRecordId.value, payload, actionOptions)
      : await createRecord(formId.value, payload, actionOptions);
    activeRecordId.value = saved.id;
    activeFlowStatus.value = saved.flowStatus;
    activeFlowInstanceId.value = saved.flowInstanceId;
    // 以保存后的记录回填：流水号生成结果与业务组件回显名称（<列名>Name / <列名>Title）立即生效
    fillFromRecord(saved as Record<string, unknown>);
    savedTip.value = `${draft ? '草稿已保存' : '保存成功'}（记录 ID：${saved.id}）`;
    ElMessage.success(draft ? '草稿已保存' : '保存成功');
    // 表单事件 onSubmit：保存成功后执行（复用用户脚本执行器与 api/ctx；失败仅提示不撤销已保存记录）
    await runFormEvent('onSubmit');
    // 标签上下文内联动：关闭对应子标签（根标签不关闭）并通知同窗口父列表刷新（同一表单的数据变更）
    if (options.completeTab !== false) {
      desktop.completeTab(tabContext.value.menuId, tabContext.value.tabId, {
        formId: formId.value,
        recordId: saved.id,
      });
    }
    return saved;
  } catch (error) {
    errorMessage.value = error instanceof ApiError || error instanceof Error ? error.message : '保存失败，请稍后重试';
    return undefined;
  } finally {
    saving.value = false;
  }
}

/** 分步表单（stepForm）：下一步前校验当前步骤已挂载字段（el-form 仅校验已注册的当前步骤字段） */
async function validateStepFields(): Promise<boolean> {
  if (!formRef.value) return true;
  const valid = await formRef.value.validate().catch(() => false);
  return valid === true;
}

/** 保存草稿：跳过前端必填校验，后端按 draft 保存（flow_status 保持 none） */
async function handleSaveDraft(): Promise<FormRecordItem | undefined> {
  return handleSubmit({ validate: false, draft: true });
}

function handleReset(): void {
  resetValues();
  formRef.value?.validate().catch(() => undefined);
  void runFormEvent('onReset');
}

/**
 * 脚本内 openForm(target, params?)：在当前窗口内打开表单子标签（目标可为表单 id；params.recordId 为编辑记录）。
 * 写记录入口菜单（permissionMenuId）按目标表单解析：优先 params.permissionMenuId，其次沿用当前入口菜单（同表单且具备写权限），
 * 再按当前用户菜单找指向目标表单的表单菜单或具备 add/edit 按钮权限的视图菜单，都没有传 null 由服务端按权限自然拒绝
 * （不再把当前菜单 id 错当目标表单的入口菜单）。
 */
async function openFormFromScript(rawTarget: unknown, rawParams?: unknown): Promise<void> {
  const targetId = typeof rawTarget === 'number' ? rawTarget : Number(String(rawTarget ?? '').trim());
  if (!Number.isInteger(targetId) || targetId <= 0) {
    throw new Error('openForm 需要合法的目标表单 ID');
  }
  const params = rawParams && typeof rawParams === 'object' ? (rawParams as Record<string, unknown>) : {};
  const rawRecordId = params.recordId;
  const recordId =
    typeof rawRecordId === 'number' && Number.isInteger(rawRecordId) && rawRecordId > 0 ? rawRecordId : null;
  const targetForm = form.value && form.value.id === targetId ? form.value : await fetchForm(targetId);
  const permissionMenuId = await resolveActionMenuId({
    menus: desktop.menus,
    targetFormId: targetId,
    editing: recordId !== null,
    explicitPermissionMenuId: params.permissionMenuId,
    currentMenuId: actionMenuId.value,
    hasButton: (code) => auth.hasButton(code),
  });
  desktop.openFormTab(renderMenuId.value, targetId, targetForm.name, {
    recordId,
    permissionMenuId,
  });
}

/**
 * 脚本内 openView(target, params?)：按视图对应的桌面菜单打开视图窗口（当前用户可见菜单内查找）。
 * params 与 openForm 一致按窗口参数传递：`recordId`（打开视图并直接进入该记录的编辑子标签）、
 * `readOnly`（为 true 时只读查看该记录；仅在 recordId 存在时生效）；其余参数忽略。
 */
function openViewFromScript(rawTarget: unknown, rawParams?: unknown): void {
  const targetViewId = typeof rawTarget === 'number' ? rawTarget : Number(String(rawTarget ?? '').trim());
  if (!Number.isInteger(targetViewId) || targetViewId <= 0) {
    throw new Error('openView 需要合法的目标视图 ID');
  }
  const menu = desktop.menus.find((item) => item.contentType === 'view' && Number(item.target) === targetViewId);
  if (!menu) {
    throw new Error(`未找到目标视图（ID：${targetViewId}）对应的桌面菜单`);
  }
  const params = rawParams && typeof rawParams === 'object' ? (rawParams as Record<string, unknown>) : {};
  const rawRecordId = params.recordId;
  const recordId =
    typeof rawRecordId === 'number' && Number.isInteger(rawRecordId) && rawRecordId > 0 ? rawRecordId : null;
  if (recordId === null) {
    desktop.openMenu(menu.id);
    return;
  }
  desktop.openMenu(menu.id, { recordId, readOnly: params.readOnly === true });
}

/** 执行用户脚本（按钮脚本 / 组件事件脚本共用同一执行器与表单 api、只读 ctx） */
async function runScript(script: string, label: string): Promise<boolean> {
  const api = buildFormScriptApi({
    menuId: renderMenuId.value,
    recordId: activeRecordId.value,
    user: auth.user,
    getValues: () => ({ ...values }),
    getValue: (field: string) => values[field],
    setValue: (field: string, value: unknown) => {
      if (!Object.prototype.hasOwnProperty.call(fieldMap.value, field)) {
        throw new Error(`字段「${field}」不存在或已隐藏`);
      }
      values[field] = value;
    },
    submit: () => handleSubmit(),
    saveDraft: () => handleSaveDraft(),
    reset: () => handleReset(),
    openForm: (target, params) => openFormFromScript(target, params),
    openView: (target, params) => openViewFromScript(target, params),
  });
  const ctx = buildFormScriptCtx({
    menuId: renderMenuId.value,
    recordId: activeRecordId.value,
    user: auth.user,
  });
  const result = await executeUserScript(script, api, ctx, { label });
  return result.ok;
}

/** 表单级事件（onSubmit/onReset）：同一执行器运行；防重入避免脚本内 api.reset()/api.submit() 递归触发 */
let formEventRunning = false;

async function runFormEvent(name: 'onSubmit' | 'onReset'): Promise<void> {
  const script = form.value?.settings?.events?.[name];
  if (!script || !script.trim() || formEventRunning) {
    return;
  }
  formEventRunning = true;
  try {
    await runScript(script, `表单「${name}」事件`);
  } finally {
    formEventRunning = false;
  }
}

/** 提交（提交审批）按钮显隐：有绑定流程且具备 submit 按钮权限；合并保存与提交时未保存的新记录也显示 */
const showApprovalControls = computed(
  () =>
    !isReadOnly.value &&
    boundFlows.value.length > 0 &&
    canSubmitApproval.value &&
    (activeRecordId.value !== null || mergeSaveSubmit.value),
);

/**
 * 提交（提交审批）：合并保存与提交开启时先保存（含必填校验）再发起审批（一步完成）；
 * 未开启时沿用 v1 语义：已有记录且表单绑定流程时提交审批，否则按保存处理。
 */
async function handleSubmitWithApproval(): Promise<void> {
  if (mergeSaveSubmit.value) {
    const willSubmit = boundFlows.value.length > 0 && canSubmitApproval.value;
    const saved = await handleSubmit({ completeTab: !willSubmit });
    if (!saved) return;
    if (willSubmit) {
      await handleSubmitApproval();
    }
    return;
  }
  if (activeRecordId.value !== null && boundFlows.value.length > 0 && canSubmitApproval.value) {
    await handleSubmitApproval();
  } else {
    await handleSubmit();
  }
}

/** 标准按钮内置语义（按表单运行时上下文）：保存 / 保存草稿 / 提交 / 重置 */
async function runStandardFormAction(action: string | null, label: string): Promise<void> {
  switch (action) {
    case 'save':
      await handleSubmit();
      break;
    case 'saveDraft':
      await handleSaveDraft();
      break;
    case 'submit':
      await handleSubmitWithApproval();
      break;
    case 'reset':
      handleReset();
      break;
    default:
      ElMessage.warning(`表单暂不支持标准按钮动作「${action ?? label}」`);
  }
}

/** 按钮业务组件点击：标准按钮走内置语义，自定义按钮执行按钮定义脚本，随后执行节点点击事件脚本 */
async function handleLayoutButtonClick(node: FormButtonLayoutNode): Promise<void> {
  const display = resolveButtonDisplay(node, buttonCatalog.value, renderMenuId.value, (code) => auth.hasButton(code));
  if (!display) {
    return;
  }
  if (display.button.type === 'custom') {
    if (display.button.script && display.button.script.trim()) {
      await runScript(display.button.script, `按钮「${display.label}」`);
    }
  } else {
    await runStandardFormAction(standardButtonActionOf(display.button), display.label);
  }
  const clickScript = node.events?.click;
  if (clickScript && clickScript.trim()) {
    await runScript(clickScript, `按钮「${display.label}」点击事件`);
  }
}

/** 字段组件事件（change）：通过同一执行器触发字段配置的变更脚本 */
async function handleFieldChange(name: string, _value: unknown): Promise<void> {
  const field = fieldMap.value[name];
  const script = field?.events?.change;
  if (!field || !script || !script.trim()) {
    return;
  }
  await runScript(script, `字段「${field.label}」变更事件`);
}

/** 字段组件事件（click）：通过同一执行器触发字段配置的点击脚本 */
async function handleFieldClick(name: string): Promise<void> {
  const field = fieldMap.value[name];
  const script = field?.events?.click;
  if (!field || !script || !script.trim()) {
    return;
  }
  await runScript(script, `字段「${field.label}」点击事件`);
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
      menuId: effectiveSubmitMenuId.value ?? null,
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
          {{ runtimeModeLabel }}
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
        :title="
          props.readOnly === true
            ? '查看模式：仅可查看记录内容，不可修改'
            : '记录正在审批中，表单字段只读，审批通过后可继续编辑'
        "
        type="warning"
        show-icon
        :closable="false"
        class="runtime-alert"
        :data-testid="props.readOnly === true ? 'runtime-view-readonly-tip' : 'runtime-readonly-tip'"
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
        :label-position="formSettings.labelPosition"
        :label-width="formSettings.labelWidth || undefined"
        :size="formSettings.size"
        :hide-required-asterisk="formSettings.hideRequiredAsterisk"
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
          :buttons="buttonCatalog"
          :button-menu-id="renderMenuId"
          :button-click-handler="handleLayoutButtonClick"
          :field-change-handler="handleFieldChange"
          :field-click-handler="handleFieldClick"
          :form-id="formId"
          :record-id="activeRecordId"
          :flow-instance-id="activeFlowInstanceId"
          :field-visible="isFieldVisible"
          :field-disabled="isFieldDisabled"
          :script-runner="runScript"
          :validate-handler="validateStepFields"
          :step-submit-handler="isReadOnly ? undefined : handleSubmitWithApproval"
        />
        <div class="runtime-actions">
          <template v-if="!isReadOnly">
            <el-button
              v-for="(entry, index) in footerButtonEntries"
              :key="index"
              :type="elButtonType(entry.display.buttonStyle)"
              :data-testid="`runtime-button-${entry.display.button.code}`"
              :data-button-id="entry.node.buttonId"
              @click="handleLayoutButtonClick(entry.node)"
            >
              <MenuIcon
                v-if="entry.display.icon"
                :icon="entry.display.icon"
                icon-type="element"
                class="runtime-button-icon"
              />
              <span>{{ entry.display.label }}</span>
            </el-button>
            <el-button
              v-for="entry in actionEntriesBeforeSubmit"
              :key="entry.key"
              :type="elButtonType(entry.style)"
              :loading="entry.action === 'save' || entry.action === 'saveDraft' ? saving : undefined"
              :data-testid="entry.testId"
              :data-button-id="entry.buttonId"
              @click="handleActionEntryClick(entry)"
            >
              <MenuIcon v-if="entry.icon" :icon="entry.icon" icon-type="element" class="runtime-button-icon" />
              <span>{{ entry.label }}</span>
            </el-button>
            <el-button v-if="formSettings.resetButton.visible" data-testid="runtime-reset-button" @click="handleReset">
              {{ formSettings.resetButton.text || '重置' }}
            </el-button>
          </template>
          <template v-if="showApprovalControls">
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
              v-if="submitActionEntry"
              :type="elButtonType(submitActionEntry.style)"
              :loading="submittingApproval"
              :data-testid="submitActionEntry.testId"
              :data-button-id="submitActionEntry.buttonId"
              @click="handleActionEntryClick(submitActionEntry)"
            >
              <MenuIcon
                v-if="submitActionEntry.icon"
                :icon="submitActionEntry.icon"
                icon-type="element"
                class="runtime-button-icon"
              />
              <span>{{ submitActionEntry.label }}</span>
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

.runtime-button-icon {
  margin-right: 4px;
}

.runtime-flow-select {
  width: 180px;
}

.runtime-approver-select {
  width: 220px;
}
</style>
