<script setup lang="ts">
import { computed, nextTick, onMounted, provide, reactive, ref, watch, type Component } from 'vue';
import { useRoute } from 'vue-router';
import FormCreate from '@form-create/element-ui';
import { ElMessage } from 'element-plus';
import {
  createRecord,
  fetchForm,
  fetchFormDeptOptions,
  fetchFormRecordOptions,
  fetchFormRoleOptions,
  fetchRecord,
  updateRecord,
} from '@/api/forms';
import {
  approveTask,
  fetchBoundFlows,
  fetchRecordFlowDetail,
  returnTransferTask,
  revokeTransferTask,
  submitApproval,
  transferTask,
  withdrawApproveTask,
  withdrawInstance,
} from '@/api/flows';
import { fetchButtonDefinitions } from '@/api/buttons';
import { fetchDeletedRecycleRecord, fetchRecycleFormDefinition } from '@/api/recycle';
import { ApiError } from '@/api/http';
import MenuIcon from '@/components/MenuIcon.vue';
import ApprovalCommentDialog from '@/components/flow/ApprovalCommentDialog.vue';
import UserPickerTrigger from '@/components/pickers/UserPickerTrigger.vue';
import { useAuthStore } from '@/stores/auth';
import { ROOT_TAB_ID, useDesktopStore } from '@/stores/desktop';
import { useTodoWidgetStore } from '@/stores/todoWidget';
import { elementIconComponent } from '@/utils/menu-icons';
import {
  isBusinessFieldType,
  type BoundFlowOption,
  type ButtonItem,
  type FlowActionButton,
  type FlowDetail,
  type FormButtonLayoutNode,
  type FormButtonStyle,
  type FormField,
  type FormItem,
  type FormRecordItem,
  type FormRelationRecordOption,
  type FormRuleNode,
  type FormSettings,
  type MenuItem,
} from '@/types/api';
import { recordFlowStatusLabel } from '@/views/flow/flow-format';
import { executeUserScript } from '@/utils/script-runner';
import { evaluateFormula } from '@/utils/formula';
import {
  collectBaseDisabledFields,
  collectLinkageRules,
  evaluateLinkageRules,
  isFieldHiddenByControl,
  type FieldLinkageState,
  type LinkageRule,
} from './field-control';
import { ROW_TABLE_FIELD_TYPES } from './form-schema';
import {
  FORM_STANDARD_ACTION_LABELS,
  collectFooterButtonNodes,
  customButtonCode,
  menuButtonCode,
  resolveButtonDisplay,
  standardButtonAction,
  type RuntimeButtonDisplay,
} from './form-buttons';
import { eventScriptToFnX } from '@/utils/event-script';
import { buildFormScriptApi, buildFormScriptCtx } from './form-script-api';
import { resolveActionMenuId } from './action-menu-context';
import { createEmptyRuntimeOptions, type RuntimeFieldOptions } from './runtime-options';
import {
  FORM_RUNTIME_KEY,
  type FormRuntimeContext,
  type RuntimeScriptExtra,
  type RuntimeState,
} from './runtime-context';
import { buildRuntimeOption, buildRuntimeRules } from './runtime-rules';
import { registerRuntimeFormComponents } from './runtime-components';
import './runtime-form.css';

/**
 * 表单运行时页面（#59）：由 @form-create/element-ui 渲染服务端规范化后的 rule JSON 与 option；
 * 原生组件直接由 form-create 渲染，LingCraft 自定义组件（业务/高级字段、子表单/表格表单族、展示/图表/
 * 审批记录/按钮、布局容器等）注册为 form-create 自定义组件（runtime-components.ts）。
 * 表单外壳保留：窗口/标签上下文、加载/错误/提交结果处理、保存/草稿/提交审批/重置按钮、按钮权限与
 * X-Menu-Id、保存/提交后关闭子标签并通知父刷新、审批期间只读、视图查看只读、自动最大化后的完整交互。
 * 写记录（新增/更新）请求头必须携带 X-Menu-Id 指定操作入口菜单：表单菜单窗口（根标签）用当前表单菜单 id，
 * 由视图运行时打开的表单子标签（标签参数带 permissionMenuId）用打开它的视图菜单 id；
 * 提交审批：已保存记录且表单绑定流程时，且当前窗口菜单具备 menu:<menuId>:submit 按钮权限（admin 始终具备）
 * 才显示「提交审批」（多流程时可选择其一），审批期间（flowStatus = pending）表单字段只读；
 * 记录被驳回（rejected）或已撤回（withdrawn）时可继续编辑并重新提交审批（创建新流程实例）。
 * 只读详情（视图「查看」/工作台待办·查看详情/待办浮窗，readOnly）：按当前用户身份显示当前节点出线审批按钮、
 * 待办审批人转交、发起人撤回/重新提交；处理成功后原地刷新流程状态并经标签上下文通知同窗口父列表刷新。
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
  /**
   * 视图「编辑」入口（openEdit，票 #87）：纯保存（不显示任何流程按钮）；
   * 审批中记录仍允许编辑（由视图编辑按钮权限控制，不锁编辑）。
   */
  viewEdit?: boolean;
  /**
   * 已删除记录只读查看（回收站「查看」，票 #84）：记录经回收站已删记录接口读取（仍按删除人隔离），
   * 始终只读（无流程按钮、不可编辑、不可保存）；表单定义同样走回收站含软删的读取接口（票 #98）。
   */
  deleted?: boolean;
}>();

interface FormCreateApi {
  form: Record<string, unknown>;
  formData: () => Record<string, unknown>;
  getValue: (field: string) => unknown;
  setValue: (fieldOrData: string | Record<string, unknown>, value?: unknown) => void;
  coverValue: (data: Record<string, unknown>) => void;
  refresh: () => void;
  validate: () => Promise<unknown>;
  /** 联动执行器应用显隐（隐藏=卸载） */
  hidden: (state: boolean, fields: string | string[]) => void;
  /** 联动执行器应用禁用（保留可见与值） */
  disabled: (state: boolean, fields: string | string[]) => void;
}

interface FnXFunction {
  (inject: Record<string, unknown>): Promise<unknown> | unknown;
}

type AsyncFnX = new (...args: string[]) => FnXFunction;
const AsyncFnXConstructor = Object.getPrototypeOf(async function () {
  /* 仅用于取得 AsyncFunction 构造器（与旧脚本执行器一致，支持顶层 await） */
}).constructor as AsyncFnX;

registerRuntimeFormComponents();
const FormCreateComponent = FormCreate as unknown as Component;

const route = useRoute();
const auth = useAuthStore();
const desktop = useDesktopStore();
const todoWidget = useTodoWidgetStore();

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
/** form-create 表单值（v-model 双向同步；初始值为字段默认值或编辑记录回显值） */
const formData = ref<Record<string, unknown>>({});
/** form-create api（校验/取值/赋值/覆盖值） */
const fapi = ref<FormCreateApi | null>(null);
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
/** 只读详情模式下的流程详情（票 #87：按当前用户身份显示流程按钮与审批按钮） */
const flowDetail = ref<FlowDetail | null>(null);
const flowActionError = ref('');
const flowActionBusy = ref(false);
/**
 * 只读详情待执行的流程动作（审批按钮 / 转交 / 撤回转交 / 退回转交人；备注弹窗确认或跳过后执行，关闭弹窗=取消不执行）
 */
type PendingDetailAction =
  | { kind: 'approve'; button: FlowActionButton }
  | { kind: 'transfer' }
  | { kind: 'transfer-revoke'; taskId: number }
  | { kind: 'transfer-return'; taskId: number };
/** 审批备注弹窗（审批出线或详情聚合开启审批备注时点击审批按钮/转交先弹窗，留空可跳过） */
const commentDialogVisible = ref(false);
const pendingDetailAction = ref<PendingDetailAction | null>(null);
/** 转交目标用户（只读详情当前待办审批人可用） */
const transferUserId = ref<number | null>(null);

/** 暴露给 form-create 自定义组件的运行时上下文（响应式状态 + 表单动作 + 字段读模型） */
const runtimeState = reactive<RuntimeState>({
  formId: null,
  recordId: null,
  flowInstanceId: null,
  flowDetailRefreshSeq: 0,
  readOnly: false,
  hideFlowSubmit: props.viewEdit === true,
  values: {},
});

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

/** 只读详情入口（视图查看/双击行；不含回收站已删记录查看与视图编辑入口） */
const isDetailEntry = computed(() => props.readOnly === true && props.deleted !== true);
/** 详情当前节点出线生成的审批按钮（仅显示 visible 按钮） */
const detailFlowActionButtons = computed<FlowActionButton[]>(() => {
  const list = flowDetail.value?.actionButtons;
  if (!Array.isArray(list)) return [];
  return list.filter((button) => button.visible);
});
/** 当前用户是否为当前待办审批人（实例审批中 + 存在本人待处理任务且停留在当前节点） */
const pendingApproveTask = computed(() => {
  const detail = flowDetail.value;
  const userId = auth.user?.id;
  if (!isDetailEntry.value || !detail || typeof userId !== 'number') return null;
  if (detail.instance.status !== 'running') return null;
  return (
    detail.tasks.find(
      (task) =>
        task.status === 'pending' &&
        task.nodeId === detail.instance.currentNodeId &&
        Number(task.assigneeId) === Number(userId),
    ) ?? null
  );
});
/** 当前审批节点是否启用审批备注 */
const detailFlowCommentEnabled = computed(() => flowDetail.value?.commentEnabled === true);
/** 当前用户可撤回转交的任务 id 列表（#108：被转交人尚未处理前，转交人收回转交任务；服务端按直接转交关系计算） */
const detailTransferRevokeTaskIds = computed<number[]>(() => {
  if (!isDetailEntry.value) return [];
  const ids = flowDetail.value?.capabilities.transferRevokeTaskIds ?? [];
  return Array.isArray(ids) ? ids.filter((id) => Number.isInteger(id) && id > 0) : [];
});
/** 当前用户可退回转交人的任务 id 列表（#108：被转交人尚未处理前退回直接转交人；服务端按直接转交关系计算） */
const detailTransferReturnTaskIds = computed<number[]>(() => {
  if (!isDetailEntry.value) return [];
  const ids = flowDetail.value?.capabilities.transferReturnTaskIds ?? [];
  return Array.isArray(ids) ? ids.filter((id) => Number.isInteger(id) && id > 0) : [];
});
const showDetailTransferRevokeAction = computed(() => detailTransferRevokeTaskIds.value.length > 0);
const showDetailTransferReturnAction = computed(() => detailTransferReturnTaskIds.value.length > 0);
/** 当前用户是否为流程发起人 */
const isFlowInitiator = computed(() => {
  const detail = flowDetail.value;
  const userId = auth.user?.id;
  if (!isDetailEntry.value || !detail || typeof userId !== 'number') return false;
  return Number(detail.instance.initiatorId) === Number(userId);
});
/**
 * 发起人「撤回」按钮：按服务端返回的动作能力渲染（仅发起人、审批中且当前停留节点尚无任何处理记录时为 true；
 * 会签部分同意后即不可撤回），前端不再自行判断实例状态。
 */
const showDetailWithdrawAction = computed(
  () => isDetailEntry.value && flowDetail.value?.capabilities.withdrawInstance === true,
);
/**
 * 审批人「撤回审批」按钮：按服务端返回的任务能力列表渲染（仅动作本人、流程停留在下一审批节点且下一节点
 * 尚无任何人处理时为对应任务 id），前端不硬编码判断；点击直接执行、不弹审批备注。
 */
const detailWithdrawApproveTaskIds = computed<number[]>(() => {
  if (!isDetailEntry.value) return [];
  const ids = flowDetail.value?.capabilities.withdrawApproveTaskIds;
  return Array.isArray(ids) ? ids.filter((id) => Number.isInteger(id) && id > 0) : [];
});
const showDetailResubmitAction = computed(() => {
  const status = flowDetail.value?.instance.status;
  return isFlowInitiator.value && (status === 'rejected' || status === 'withdrawn');
});
/** 重新提交沿用原流程；若流程含未绑定字段的发起人自选节点则需在详情选择审批人 */
const resubmitFlowNodes = computed(() => {
  const detail = flowDetail.value;
  if (!showDetailResubmitAction.value || !detail) return [];
  return boundFlows.value.find((flow) => flow.id === detail.instance.flowId)?.initiatorSelectNodes ?? [];
});
/** 重新提交：需手动选人的节点（未绑定表单字段） */
const manualResubmitNodes = computed(() => resubmitFlowNodes.value.filter((node) => !node.initiatorField));
/** 重新提交：绑定表单字段的节点（取记录字段值为审批人，不再手动选择） */
const boundResubmitNodes = computed(() => resubmitFlowNodes.value.filter((node) => Boolean(node.initiatorField)));
/**
 * 重新提交使用的提交入口菜单 id（X-Menu-Id 与 submit 按钮权限校验）：
 * 优先标签显式 submitMenuId / 可访问的表单菜单 / 当前视图入口菜单中具备 submit 按钮权限者；
 * 都没有时回退可访问入口菜单（由服务端按权限自然拒绝，不绕过校验）。
 */
const resubmitSubmitMenuId = computed<number | null>(() => {
  if (!form.value || !formId.value) return null;
  const accessibleMenus = desktop.menus;
  const accessibleIds = new Set(accessibleMenus.map((menu) => Number(menu.id)));
  const formMenuIds = new Set<number>(form.value.formMenuIds ?? []);
  for (const menu of desktop.formMenusFor(formId.value)) {
    formMenuIds.add(Number(menu.id));
  }
  const candidates: number[] = [];
  if (typeof props.submitMenuId === 'number' && props.submitMenuId > 0) candidates.push(props.submitMenuId);
  candidates.push(...formMenuIds);
  if (typeof props.permissionMenuId === 'number' && props.permissionMenuId > 0) {
    candidates.push(props.permissionMenuId);
  }
  const seen = new Set<number>();
  for (const id of candidates) {
    if (seen.has(id)) continue;
    seen.add(id);
    if (accessibleIds.has(id) && auth.hasButton(menuButtonCode(id, 'submit'))) {
      return id;
    }
  }
  return candidates.find((id) => accessibleIds.has(id)) ?? props.permissionMenuId ?? null;
});
/** 详情流程按钮区：待办审批人显示当前节点出线审批按钮与转交；发起人显示撤回/重新提交；转交双方显示撤回转交/退回转交人 */
const showDetailApproveActions = computed(
  () => pendingApproveTask.value !== null && detailFlowActionButtons.value.length > 0,
);
/** 详情待办审批人可转交当前待办（不依赖出线按钮组） */
const showDetailTransferAction = computed(() => pendingApproveTask.value !== null);
const showDetailFlowActions = computed(
  () =>
    isDetailEntry.value &&
    (showDetailApproveActions.value ||
      showDetailTransferAction.value ||
      showDetailTransferRevokeAction.value ||
      showDetailTransferReturnAction.value ||
      showDetailWithdrawAction.value ||
      detailWithdrawApproveTaskIds.value.length > 0 ||
      showDetailResubmitAction.value),
);
/** 备注弹窗上下文：触发动作的按钮名称（转交 / 撤回转交 / 退回转交人） */
const pendingDetailActionLabel = computed(() => {
  const action = pendingDetailAction.value;
  if (!action) return '';
  if (action.kind === 'transfer') return '转交';
  if (action.kind === 'transfer-revoke') return '撤回转交';
  if (action.kind === 'transfer-return') return '退回转交人';
  return action.button.label || action.button.name;
});

/** 审批按钮是否显示目标节点后缀：多个按钮或退回发起人（指向开始节点）时提示流转去向 */
function showDetailTargetSuffix(button: FlowActionButton): boolean {
  return (
    Boolean(button.targetNodeName) && (detailFlowActionButtons.value.length > 1 || button.targetNodeType === 'start')
  );
}

/** 当前待提交的流程（单流程自动选中；多流程取下拉所选） */
const selectedFlow = computed<BoundFlowOption | null>(() => {
  if (boundFlows.value.length === 1) return boundFlows.value[0];
  return boundFlows.value.find((flow) => flow.id === selectedFlowId.value) ?? null;
});

/** 待提交流程中的「发起人自选」审批节点（未绑定字段的提交前需手动选择审批人；绑定字段的取表单字段值） */
const initiatorSelectNodes = computed(() => selectedFlow.value?.initiatorSelectNodes ?? []);
/** 发起人自选：需手动选人的节点（未绑定表单字段） */
const manualInitiatorNodes = computed(() => initiatorSelectNodes.value.filter((node) => !node.initiatorField));
/** 发起人自选：绑定表单字段的节点（取提交时字段值为审批人，不再弹手动选择） */
const boundInitiatorNodes = computed(() => initiatorSelectNodes.value.filter((node) => Boolean(node.initiatorField)));

const formId = computed(() => {
  const parsed = Number(props.menu.target);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
});

/** 审批期间（pending，视图「编辑」入口除外）、视图「查看」只读模式或回收站已删记录查看：禁用输入、隐藏保存/重置与提交审批 */
const isReadOnly = computed(
  () =>
    (activeFlowStatus.value === 'pending' && props.viewEdit !== true) ||
    props.readOnly === true ||
    props.deleted === true,
);
/** 记录模式标签：查看（只读）/ 编辑 / 新增 */
const runtimeModeLabel = computed(() => {
  if (props.readOnly === true || props.deleted === true) return '查看记录';
  return activeRecordId.value ? '编辑记录' : '新增记录';
});
/** 只读提示文案与 testid：回收站已删记录 / 视图查看 / 审批中只读 */
const readOnlyTip = computed(() => {
  if (props.deleted === true) return '回收站查看模式：记录已删除，仅可查看内容，不可修改';
  if (props.readOnly === true) return '查看模式：仅可查看记录内容，不可修改';
  return '记录正在审批中，表单字段只读，审批通过后可继续编辑';
});
const readOnlyTipTestId = computed(() => {
  if (props.deleted === true) return 'runtime-deleted-readonly-tip';
  if (props.readOnly === true) return 'runtime-view-readonly-tip';
  return 'runtime-readonly-tip';
});
/**
 * 启用草稿（票 #88 草稿矩阵）：仅对绑定流程的表单生效。
 * 开启时新建仅「保存」草稿，保存后当前标签原地转详情并显示「保存」+「提交」；关闭时新建仅「提交」。
 * 无流程绑定的表单不受该开关影响，任何状态仅「保存」。
 */
const draftEnabled = computed(() => form.value?.draftEnabled === true);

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

/**
 * 表单内联自定义按钮（表单级 buttons 与 lcButton 内联节点）的授权菜单上下文：
 * 表单内联自定义按钮配置（ownerType=form）的有效权限码只按指向该表单的表单菜单解析
 * （`menu:<formMenuId>:custom:<key>`）；从视图入口/工作台草稿打开表单时窗口菜单不是表单菜单，
 * 不能直接拿窗口菜单 id 当按钮权限上下文，优先使用表单详情返回的 formMenuIds。
 * 表单没有任何表单菜单时普通用户没有按钮授权上下文（隐藏）；超管沿用窗口菜单 id 保持按钮可见（hasButton 恒真）。
 */
const customButtonMenuIds = computed<number[]>(() => {
  const ids = form.value?.formMenuIds ?? [];
  if (ids.length > 0) {
    return [...ids];
  }
  return auth.user?.isSuperAdmin === true ? [renderMenuId.value] : [];
});

/** 表单内联自定义按钮的有效权限码：按表单菜单上下文逐个校验 menu:<formMenuId>:custom:<key>，未授权返回 null */
function formCustomButtonCode(key: string): string | null {
  const code =
    customButtonMenuIds.value.map((menuId) => customButtonCode(menuId, key)).find((item) => auth.hasButton(item)) ??
    null;
  return code;
}

/** 表单底部位置（formFooter）的按钮布局节点及其运行时展示（无权限/定义隐藏时过滤） */
const footerButtonEntries = computed<Array<{ node: FormButtonLayoutNode; display: RuntimeButtonDisplay }>>(() => {
  const nodes = collectFooterButtonNodes(form.value?.layout ?? []);
  const entries: Array<{ node: FormButtonLayoutNode; display: RuntimeButtonDisplay }> = [];
  for (const node of nodes) {
    const display = resolveButtonDisplay(
      node,
      buttonCatalog.value,
      renderMenuId.value,
      (code) => auth.hasButton(code),
      customButtonMenuIds.value,
    );
    if (!display) {
      continue;
    }
    // 视图编辑入口纯保存：表单底部提交（流程）按钮不显示
    if (props.viewEdit === true && display.action === 'submit') {
      continue;
    }
    entries.push({ node, display });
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
 * 「保存」按钮显隐（草稿矩阵）：
 * - 视图编辑入口（#87）：纯保存，显示；
 * - 无流程绑定：任何状态仅「保存」，显示；
 * - 绑定流程：新建时开启草稿才显示（关闭草稿新建仅「提交」），已有记录详情显示；
 * - 表单级配置隐藏提交按钮时保持历史行为不渲染。
 */
const showSaveAction = computed(() => {
  if (formSettings.value.submitButton.visible === false) return false;
  if (props.viewEdit === true) return true;
  if (boundFlows.value.length === 0) return true;
  if (activeRecordId.value !== null) return true;
  return draftEnabled.value;
});

/**
 * 表单按钮配置 → 运行时动作按钮（按配置排序；过滤定义/本地隐藏、按权限，并统一按草稿矩阵显隐）：
 * - 内联自定义按钮（key）：权限码 menu:<menuId>:custom:<key>，点击执行事件脚本（function onClick($inject)）；
 * - 旧目录自定义按钮引用（兼容）：按定义权限码显示并执行其 JS 脚本；
 * - 标准按钮走内置语义（save/submit）；旧「保存草稿」按钮不再单独渲染（保存永远产生草稿），
 *   提交按钮显隐由 showApprovalControls 决定（无流程隐藏；开启草稿新建隐藏，保存转详情后显示）。
 */
const actionEntries = computed<RuntimeActionEntry[]>(() => {
  const formValue = form.value;
  if (!formValue) return [];
  const configs = [...(formValue.buttons ?? [])].sort((a, b) => a.sort - b.sort);
  const entries: RuntimeActionEntry[] = [];
  for (const config of configs) {
    if (config.visible === false) continue;
    if (config.key) {
      if (!formCustomButtonCode(config.key)) continue;
      entries.push({
        key: `custom:${config.key}`,
        action: null,
        testId: `runtime-action-button-custom-${config.key}`,
        label: config.label || '自定义按钮',
        icon: config.icon || '',
        style: (config.buttonStyle ?? 'default') as FormButtonStyle,
        custom: true,
        buttonId: 0,
        script: config.events?.click ?? null,
      });
      continue;
    }
    if (config.action) {
      const action = config.action;
      if (action === 'save') {
        if (!showSaveAction.value) continue;
        entries.push({
          key: 'save',
          action,
          testId: 'runtime-submit',
          label: formSettings.value.submitButton.text || config.label || FORM_STANDARD_ACTION_LABELS.save,
          icon: config.icon || '',
          style: 'primary',
          custom: false,
          buttonId: 0,
          script: null,
        });
      } else if (action === 'saveDraft') {
        // 草稿矩阵：保存按钮统一承载草稿语义，不再单独渲染「保存草稿」
        continue;
      } else if (action === 'submit') {
        if (!showApprovalControls.value) continue;
        entries.push({
          key: 'submit',
          action,
          testId: 'runtime-submit-approval',
          label: config.label || FORM_STANDARD_ACTION_LABELS.submit,
          icon: config.icon || '',
          style: 'warning',
          custom: false,
          buttonId: 0,
          script: null,
        });
      }
      continue;
    }
    const def = buttonCatalog.value[config.buttonId];
    if (!def || def.visible === false) continue;
    // 表单按钮 icon 为空 = 真无图标（不回退按钮目录默认图标）
    const icon = config.icon || '';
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
    const action = standardButtonAction(def);
    if (action === 'save') {
      if (!showSaveAction.value) continue;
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
      // 草稿矩阵：保存按钮统一承载草稿语义，不再单独渲染「保存草稿」
      continue;
    } else if (action === 'submit') {
      if (!showApprovalControls.value) continue;
      entries.push({
        key: 'submit',
        action,
        testId: 'runtime-submit-approval',
        label: config.label || def.name || FORM_STANDARD_ACTION_LABELS.submit,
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
    await handleSaveAction();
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

/** 当前表单值快照（优先取 form-create 引擎值，未挂载时取本地值） */
function currentValues(): Record<string, unknown> {
  const api = fapi.value;
  if (api) {
    return api.formData() as Record<string, unknown>;
  }
  return formData.value;
}

/** 绑定字段的审批人 ID：单选取单个数字 ID，多选展开数组并去重 */
function boundInitiatorFieldIds(field: FormField, source: Record<string, unknown>): number[] {
  const raw = source[field.name];
  const ids: number[] = [];
  const push = (value: unknown): void => {
    if (value === null || value === undefined || value === '') return;
    const id = Number(value);
    if (Number.isInteger(id) && id > 0 && !ids.includes(id)) ids.push(id);
  };
  if (field.multiple === true) {
    if (Array.isArray(raw)) raw.forEach(push);
    return ids;
  }
  push(raw);
  return ids;
}

/** 校验发起人自选绑定字段（提交/重新提交前）：字段存在且为 userPicker，且取值非空 */
function validateBoundInitiatorFields(
  nodes: Array<{ nodeId: string; nodeName: string; initiatorField: string | null }>,
  fields: FormField[],
  source: Record<string, unknown>,
): string | null {
  for (const node of nodes) {
    if (!node.initiatorField) continue;
    const field = fields.find((item) => item.name === node.initiatorField);
    if (!field || field.type !== 'userPicker') {
      return `审批节点「${node.nodeName}」绑定的表单字段不存在或不是用户弹窗选择器：${node.initiatorField}`;
    }
    if (boundInitiatorFieldIds(field, source).length === 0) {
      return `审批节点「${node.nodeName}」绑定的表单字段「${field.label}」为空，请选择审批人`;
    }
  }
  return null;
}

/** 写入单个字段值（脚本 api.setValue / 带出字段复用）：字段须存在于当前可编辑字段 */
function setRuntimeValue(field: string, value: unknown): void {
  if (!Object.prototype.hasOwnProperty.call(fieldMap.value, field)) {
    throw new Error(`字段「${field}」不存在或已隐藏`);
  }
  const api = fapi.value;
  if (api) {
    api.setValue(field, value);
    api.refresh();
  } else {
    formData.value = { ...formData.value, [field]: value };
  }
}

/** 字段联动规则（从规则树收集；运行时由统一执行器求值，渲染树中已剥离 control） */
const linkageRules = ref<LinkageRule[]>([]);
/** 原本即禁用的字段（计算字段 / 流水号 / 自动编号等，联动启用不得覆盖其只读） */
const baseDisabledFields = ref<Set<string>>(new Set());
/** 最近一次已应用到表单引擎的联动状态（避免重复调用 api.hidden/api.disabled） */
let appliedLinkage: Record<string, FieldLinkageState> = {};

/** 按当前表单值求值联动并应用到 form-create 引擎：隐藏=卸载（不渲染/不校验/不入参），禁用=不可编辑但保留值与可见 */
function applyLinkageStates(force = false): void {
  const api = fapi.value;
  if (!api) return;
  const states = evaluateLinkageRules(linkageRules.value, currentValues());
  for (const [name, state] of Object.entries(states)) {
    if (!fieldMap.value[name]) continue;
    const previous = appliedLinkage[name];
    if (
      state.visibilityManaged &&
      (force ||
        !previous ||
        previous.visibilityManaged !== state.visibilityManaged ||
        previous.visible !== state.visible)
    ) {
      api.hidden(!state.visible, name);
    }
    if (
      state.disableManaged &&
      (force || !previous || previous.disableManaged !== state.disableManaged || previous.disabled !== state.disabled)
    ) {
      api.disabled(state.disabled || baseDisabledFields.value.has(name), name);
    }
  }
  appliedLinkage = states;
}

/** 字段联动显隐：按执行器求值结果（保存入参同步跳过隐藏字段） */
function isFieldVisible(name: string): boolean {
  const field = fieldMap.value[name];
  if (!field) return false;
  const values = currentValues();
  if (linkageRules.value.length > 0) {
    const state = evaluateLinkageRules(linkageRules.value, values)[name];
    if (state) return state.visible;
  }
  return !isFieldHiddenByControl(field, values);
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

/**
 * 重算计算字段：scopeSource 提供时写回该普通对象（初始化/重置阶段），
 * 否则通过 form-create api.setValue 批量写回表单引擎（触发联动/校验/值同步）。
 */
function recomputeComputedFields(scopeSource?: Record<string, unknown>): void {
  if (recomputingComputed) return;
  const computedFields = visibleFields.value.filter(
    (field) => typeof field.computed === 'string' && field.computed.trim() !== '',
  );
  if (computedFields.length === 0) return;
  recomputingComputed = true;
  try {
    const scope: Record<string, unknown> = { ...(scopeSource ?? currentValues()) };
    const updates: Record<string, unknown> = {};
    for (const field of computedFields) {
      const result = evaluateFormula(field.computed as string, scope);
      const next = coerceComputedValue(field, result);
      if (scope[field.name] !== next) {
        scope[field.name] = next;
        if (scopeSource) {
          scopeSource[field.name] = next;
        } else {
          updates[field.name] = next;
        }
      }
    }
    if (!scopeSource && Object.keys(updates).length > 0) {
      const api = fapi.value;
      if (api) {
        api.setValue(updates);
        api.refresh();
      } else {
        formData.value = { ...formData.value, ...updates };
      }
    }
  } finally {
    recomputingComputed = false;
  }
}

watch(
  formData,
  () => {
    recomputeComputedFields();
    applyLinkageStates();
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
    // 编号生成：新增记录时自动生成唯一编号（前缀可选）；编辑记录回显时由记录值覆盖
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

/** 将完整表单值集合写入 form-create 引擎（coverValue 覆盖所有字段，缺失字段置 undefined） */
function applyValuesToEngine(next: Record<string, unknown>): void {
  const api = fapi.value;
  if (api) {
    api.coverValue(next);
    api.refresh();
  }
  formData.value = { ...next };
  applyLinkageStates();
}

/** 重置表单：新增/编辑均回到字段默认值（与旧运行时一致），并重算公式、清空回显名称 */
function resetValues(): void {
  if (!form.value) return;
  const next: Record<string, unknown> = {};
  for (const field of visibleFields.value) {
    next[field.name] = defaultToInputValue(field);
  }
  for (const key of Object.keys(displays)) {
    delete displays[key];
  }
  savedTip.value = '';
  recomputeComputedFields(next);
  applyValuesToEngine(next);
}

function fillFromRecord(record: Record<string, unknown>): void {
  if (!form.value) return;
  const next: Record<string, unknown> = {};
  for (const field of visibleFields.value) {
    const raw = record[field.name];
    if (field.type === 'userSelect' || field.type === 'deptSelect' || field.type === 'relation') {
      next[field.name] = typeof raw === 'number' && raw > 0 ? raw : undefined;
      const displayKey = field.type === 'relation' ? `${field.name}Title` : `${field.name}Name`;
      const display = record[displayKey];
      displays[field.name] = typeof display === 'string' && display !== '' ? display : null;
    } else if (field.type === 'userPicker' || field.type === 'deptPicker' || field.type === 'rolePicker') {
      // 用户/部门默认单选；角色默认多选（显式 multiple=false 为单选）
      const multiple = field.type === 'rolePicker' ? field.multiple !== false : field.multiple === true;
      if (multiple) {
        next[field.name] = Array.isArray(raw)
          ? raw.map((item) => Number(item)).filter((id) => Number.isInteger(id) && id > 0)
          : [];
        const names = record[`${field.name}Names`];
        displays[field.name] =
          Array.isArray(names) && names.length > 0 ? names.map((name) => String(name)).join('、') : null;
      } else {
        next[field.name] = typeof raw === 'number' && raw > 0 ? raw : undefined;
        const display = record[`${field.name}Name`];
        displays[field.name] = typeof display === 'string' && display !== '' ? display : null;
      }
    } else if (field.type === 'serial') {
      next[field.name] = typeof raw === 'string' && raw !== '' ? raw : undefined;
    } else if (field.type === 'city') {
      next[field.name] = Array.isArray(raw) && raw.length > 0 ? raw.map((item) => String(item)) : undefined;
    } else if (field.type === 'tdtMap') {
      next[field.name] =
        raw && typeof raw === 'object' && !Array.isArray(raw) ? { ...(raw as Record<string, unknown>) } : undefined;
    } else if (field.type === 'dataSelect') {
      if (field.multiple) {
        next[field.name] = Array.isArray(raw) ? raw.map((item) => String(item)) : [];
      } else {
        next[field.name] = typeof raw === 'string' && raw !== '' ? raw : undefined;
      }
    } else if (field.type === 'dataTable' || field.type === 'vxeTable') {
      next[field.name] = Array.isArray(raw)
        ? raw.filter((item): item is string | number => typeof item === 'string' || typeof item === 'number')
        : [];
    } else if (field.type === 'subform' || ROW_TABLE_FIELD_TYPES.includes(field.type)) {
      next[field.name] = Array.isArray(raw) ? cloneTableRows(raw) : [];
    } else if (field.type === 'switch') {
      next[field.name] = raw === true;
    } else if (field.type === 'checkbox' || field.type === 'multiSelect') {
      next[field.name] = Array.isArray(raw) ? [...(raw as string[])] : [];
    } else if (field.type === 'transfer' || field.type === 'tree') {
      next[field.name] = Array.isArray(raw) ? raw.map((item) => String(item)) : [];
    } else if (field.type === 'upload') {
      next[field.name] = Array.isArray(raw)
        ? raw
            .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
            .map((item) => ({ ...item }))
        : [];
    } else if (field.type === 'dateRange' || field.type === 'timeRange' || field.type === 'cascader') {
      next[field.name] = Array.isArray(raw) && raw.length > 0 ? [...raw] : undefined;
    } else if (field.type === 'number' || field.type === 'rate' || field.type === 'slider') {
      const numeric = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : NaN;
      next[field.name] = Number.isFinite(numeric) ? numeric : undefined;
    } else if (
      field.type === 'colorPicker' ||
      field.type === 'time' ||
      field.type === 'treeSelect' ||
      field.type === 'richText' ||
      field.type === 'signaturePad' ||
      field.type === 'password'
    ) {
      next[field.name] = typeof raw === 'string' && raw !== '' ? raw : undefined;
    } else {
      next[field.name] = raw === null || raw === undefined ? undefined : raw;
    }
  }
  recomputeComputedFields(next);
  applyValuesToEngine(next);
}

/** 按表单中的业务组件字段加载运行时候选项：部门树、角色列表、关联表单目标记录（用户一律走远程分页选择，不再下载全量） */
async function loadOptions(loadedForm: FormItem): Promise<void> {
  const fields = loadedForm.fields.filter((field) => !field.hidden);
  const hasDept = fields.some((field) => field.type === 'deptSelect' || field.type === 'deptPicker');
  const hasRole = fields.some((field) => field.type === 'rolePicker');
  const relationFields = fields.filter(
    (field) => field.type === 'relation' && typeof field.targetFormId === 'number' && field.targetFormId > 0,
  );
  const [depts, roles, ...relationLists] = await Promise.all([
    hasDept ? fetchFormDeptOptions() : Promise.resolve([]),
    hasRole ? fetchFormRoleOptions() : Promise.resolve([]),
    ...relationFields.map((field) => fetchFormRecordOptions(field.targetFormId as number)),
  ]);
  options.users = [];
  options.userTree = [];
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
    // 回收站「查看」已删记录：定义走回收站含软删的读取接口（表单定义被软删后普通定义接口 404、
    // 非超管无表单权限还会 403），其余入口读在库定义
    const loadedForm =
      props.deleted === true ? await fetchRecycleFormDefinition(formId.value) : await fetchForm(formId.value);
    form.value = loadedForm;
    rebuildRuntimeRule(loadedForm);
    resetValues();
    activeFlowStatus.value = 'none';
    activeFlowInstanceId.value = null;
    flowDetail.value = null;
    flowActionError.value = '';
    pendingDetailAction.value = null;
    transferUserId.value = null;
    commentDialogVisible.value = false;
    try {
      const buttons = await fetchButtonDefinitions();
      buttonCatalog.value = Object.fromEntries(buttons.map((button) => [button.id, button]));
    } catch {
      buttonCatalog.value = {};
    }
    // 已删记录只读查看不显示任何流程按钮，无需拉取绑定流程（表单定义软删后该接口也不保证可用）
    if (props.deleted !== true) {
      try {
        boundFlows.value = await fetchBoundFlows(formId.value);
        selectedFlowId.value = boundFlows.value.length === 1 ? boundFlows.value[0].id : null;
      } catch {
        boundFlows.value = [];
      }
    } else {
      boundFlows.value = [];
      selectedFlowId.value = null;
    }
    try {
      await loadOptions(loadedForm);
    } catch (error) {
      // 已删记录只读查看：关联目标表单可能已软删导致候选项读取失败，字段值与回显名称随记录返回，不阻断查看
      if (props.deleted !== true) {
        errorMessage.value = error instanceof ApiError || error instanceof Error ? error.message : '选项加载失败';
      }
    }
    const requestedRecordId = targetRecordId();
    activeRecordId.value = null;
    if (requestedRecordId !== null) {
      try {
        // 回收站「查看」已删记录：走回收站已删记录读取接口（按删除人隔离），其余入口读在库记录
        const record =
          props.deleted === true
            ? await fetchDeletedRecycleRecord(formId.value, requestedRecordId)
            : await fetchRecord(formId.value, requestedRecordId);
        fillFromRecord(record);
        activeRecordId.value = requestedRecordId;
        activeFlowStatus.value = typeof record.flowStatus === 'string' ? record.flowStatus : 'none';
        activeFlowInstanceId.value = record.flowInstanceId ?? null;
        if (isDetailEntry.value) {
          await loadDetailFlow();
        }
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

/** 只读详情：按当前记录加载流程详情（发起人/待办审批人身份与当前节点出线审批按钮） */
async function loadDetailFlow(): Promise<void> {
  if (!isDetailEntry.value || !formId.value || activeRecordId.value === null) {
    flowDetail.value = null;
    return;
  }
  flowActionError.value = '';
  try {
    flowDetail.value = await fetchRecordFlowDetail(formId.value, activeRecordId.value);
  } catch (error) {
    flowDetail.value = null;
    flowActionError.value = error instanceof ApiError || error instanceof Error ? error.message : '流程信息加载失败';
  }
}

/** 详情流程动作成功后的统一刷新：提示结果并通知父列表/浮窗，再更新记录流程状态与流程详情 */
async function refreshDetailFlowAfterAction(message: string): Promise<void> {
  savedTip.value = message;
  ElMessage.success(message);
  if (!isDetailEntry.value || !formId.value || activeRecordId.value === null) return;
  // 动作已成功：先立即通知同窗口父列表（工作台/视图）与待办浮窗刷新，不受后续重新拉取失败影响
  desktop.notifyTabSaved(tabContext.value.menuId, tabContext.value.tabId, {
    kind: 'form',
    formId: formId.value,
    recordId: activeRecordId.value,
  });
  // 待办浮窗（若已启用）立即刷新徽标与列表
  todoWidget.refreshIfActive();
  try {
    const previousInstanceId = activeFlowInstanceId.value;
    const record = await fetchRecord(formId.value, activeRecordId.value);
    activeFlowStatus.value = typeof record.flowStatus === 'string' ? record.flowStatus : 'none';
    activeFlowInstanceId.value = record.flowInstanceId ?? null;
    flowDetail.value = await fetchRecordFlowDetail(formId.value, activeRecordId.value);
    // 同一实例（同意/转交/撤回）实例 id 不变，经刷新序号让审批记录组件原地重载；重新提交由实例 id 变化触发
    if (activeFlowInstanceId.value === previousInstanceId) {
      runtimeState.flowDetailRefreshSeq += 1;
    }
  } catch (error) {
    flowActionError.value =
      error instanceof ApiError || error instanceof Error ? error.message : '流程信息刷新失败，请稍后重试';
  }
}

/** 点击详情审批按钮：该出线按钮开启审批备注时先弹备注框（留空可跳过），未开启时直接执行 */
function requestDetailApprove(button: FlowActionButton): void {
  if (!pendingApproveTask.value || flowActionBusy.value) return;
  flowActionError.value = '';
  const commentEnabled = button.commentEnabled ?? detailFlowCommentEnabled.value;
  if (!commentEnabled) {
    void runDetailApprove(button, null);
    return;
  }
  pendingDetailAction.value = { kind: 'approve', button };
  commentDialogVisible.value = true;
}

/** 点击详情「转交」：需先选择目标用户；当前审批节点开启审批备注时先弹备注框（沿用详情聚合开关） */
function requestDetailTransfer(): void {
  if (!pendingApproveTask.value || flowActionBusy.value) return;
  flowActionError.value = '';
  if (transferUserId.value === null) {
    flowActionError.value = '请选择转交目标用户';
    return;
  }
  if (!detailFlowCommentEnabled.value) {
    void runDetailTransfer(null);
    return;
  }
  pendingDetailAction.value = { kind: 'transfer' };
  commentDialogVisible.value = true;
}

/** 点击详情「撤回转交」（#108）：始终弹出审批备注弹窗（可跳过），确认或跳过后由转交人收回对应转交任务 */
function requestDetailTransferRevoke(taskId: number): void {
  if (!Number.isInteger(taskId) || taskId <= 0 || flowActionBusy.value) return;
  flowActionError.value = '';
  pendingDetailAction.value = { kind: 'transfer-revoke', taskId };
  commentDialogVisible.value = true;
}

/** 点击详情「退回转交人」（#108）：始终弹出审批备注弹窗（可跳过），确认或跳过后把对应转交任务退回直接转交人 */
function requestDetailTransferReturn(taskId: number): void {
  if (!Number.isInteger(taskId) || taskId <= 0 || flowActionBusy.value) return;
  flowActionError.value = '';
  pendingDetailAction.value = { kind: 'transfer-return', taskId };
  commentDialogVisible.value = true;
}

/** 备注弹窗「确认」：携带填写的审批备注执行（留空等同跳过） */
function confirmDetailComment(comment: string): void {
  const action = pendingDetailAction.value;
  pendingDetailAction.value = null;
  commentDialogVisible.value = false;
  if (!action) return;
  const text = comment.trim() ? comment.trim() : null;
  if (action.kind === 'transfer') {
    void runDetailTransfer(text);
  } else if (action.kind === 'transfer-revoke') {
    void runDetailTransferRevoke(action.taskId, text);
  } else if (action.kind === 'transfer-return') {
    void runDetailTransferReturn(action.taskId, text);
  } else {
    void runDetailApprove(action.button, text);
  }
}

/** 备注弹窗「跳过」：不带审批备注直接执行 */
function skipDetailComment(): void {
  confirmDetailComment('');
}

watch(commentDialogVisible, (visible) => {
  if (!visible) pendingDetailAction.value = null;
});

/** 执行详情审批动作：沿所点审批按钮对应出线流转（approveTask 携带 edgeId 与审批备注） */
async function runDetailApprove(button: FlowActionButton, comment: string | null): Promise<void> {
  const task = pendingApproveTask.value;
  if (!task || flowActionBusy.value) return;
  flowActionBusy.value = true;
  flowActionError.value = '';
  try {
    await approveTask(task.id, comment ?? undefined, button.edgeId || null);
    let message = '审批已提交';
    if (button.targetNodeType === 'start') {
      message = '已退回发起人';
    } else if (button.targetNodeType === 'end') {
      message = '审批已通过';
    }
    await refreshDetailFlowAfterAction(message);
  } catch (error) {
    flowActionError.value =
      error instanceof ApiError || error instanceof Error ? error.message : '审批处理失败，请稍后重试';
  } finally {
    flowActionBusy.value = false;
  }
}

/** 执行详情转交：把当前待办交给所选启用用户（同节点新建对方待办，审批历史追加转交记录） */
async function runDetailTransfer(comment: string | null): Promise<void> {
  const task = pendingApproveTask.value;
  if (!task || flowActionBusy.value || transferUserId.value === null) return;
  flowActionBusy.value = true;
  flowActionError.value = '';
  try {
    await transferTask(task.id, { targetUserId: transferUserId.value, comment: comment ?? undefined });
    await refreshDetailFlowAfterAction('审批已转交');
  } catch (error) {
    flowActionError.value =
      error instanceof ApiError || error instanceof Error ? error.message : '转交失败，请稍后重试';
  } finally {
    flowActionBusy.value = false;
  }
}

/** 撤回审批（能力字段允许时）：本人刚点的通过动作收回，流程回到原审批节点重新待审批（不弹审批备注） */
async function handleDetailWithdrawApprove(taskId: number): Promise<void> {
  if (flowActionBusy.value) return;
  flowActionBusy.value = true;
  flowActionError.value = '';
  try {
    await withdrawApproveTask(taskId);
    await refreshDetailFlowAfterAction('已撤回审批');
  } catch (error) {
    flowActionError.value =
      error instanceof ApiError || error instanceof Error ? error.message : '撤回审批失败，请稍后重试';
  } finally {
    flowActionBusy.value = false;
  }
}

/** 执行详情「撤回转交」（#108）：收回被转交人未处理的转交任务，转交人获得同节点同轮新待办 */
async function runDetailTransferRevoke(taskId: number, comment: string | null): Promise<void> {
  if (flowActionBusy.value) return;
  flowActionBusy.value = true;
  flowActionError.value = '';
  try {
    await revokeTransferTask(taskId, comment ?? undefined);
    await refreshDetailFlowAfterAction('已撤回转交');
  } catch (error) {
    flowActionError.value =
      error instanceof ApiError || error instanceof Error ? error.message : '撤回转交失败，请稍后重试';
  } finally {
    flowActionBusy.value = false;
  }
}

/** 执行详情「退回转交人」（#108）：被转交人把未处理的转交任务退回直接转交人 */
async function runDetailTransferReturn(taskId: number, comment: string | null): Promise<void> {
  if (flowActionBusy.value) return;
  flowActionBusy.value = true;
  flowActionError.value = '';
  try {
    await returnTransferTask(taskId, comment ?? undefined);
    await refreshDetailFlowAfterAction('已退回转交人');
  } catch (error) {
    flowActionError.value =
      error instanceof ApiError || error instanceof Error ? error.message : '退回转交人失败，请稍后重试';
  } finally {
    flowActionBusy.value = false;
  }
}

/** 发起人撤回流程实例（能力字段允许时）：实例与记录变为已撤回，详情按钮切换为「重新提交」 */
async function handleDetailWithdraw(): Promise<void> {
  const detail = flowDetail.value;
  if (!detail || flowActionBusy.value) return;
  flowActionBusy.value = true;
  flowActionError.value = '';
  try {
    await withdrawInstance(detail.instance.id);
    await refreshDetailFlowAfterAction('流程已撤回');
  } catch (error) {
    flowActionError.value =
      error instanceof ApiError || error instanceof Error ? error.message : '撤回失败，请稍后重试';
  } finally {
    flowActionBusy.value = false;
  }
}

/** 发起人重新提交已驳回/已撤回的记录：沿原流程创建新流程实例（需具备 submit 入口按钮权限） */
async function handleDetailResubmit(): Promise<void> {
  const detail = flowDetail.value;
  if (!detail || !formId.value || activeRecordId.value === null || flowActionBusy.value) return;
  flowActionError.value = '';
  const boundError = validateBoundInitiatorFields(
    boundResubmitNodes.value,
    form.value?.fields ?? [],
    (detail.record ?? {}) as Record<string, unknown>,
  );
  if (boundError) {
    flowActionError.value = boundError;
    return;
  }
  const selections: Record<string, number[]> = {};
  for (const node of manualResubmitNodes.value) {
    const ids = (approverSelections[node.nodeId] ?? []).filter((id) => Number.isInteger(id) && id > 0);
    if (ids.length === 0) {
      flowActionError.value = `审批节点「${node.nodeName}」为发起人自选，请选择审批人`;
      return;
    }
    selections[node.nodeId] = ids;
  }
  flowActionBusy.value = true;
  try {
    const instance = await submitApproval(formId.value, activeRecordId.value, {
      flowId: detail.instance.flowId,
      menuId: resubmitSubmitMenuId.value ?? null,
      approverSelections: manualResubmitNodes.value.length > 0 ? selections : undefined,
    });
    await refreshDetailFlowAfterAction(`已重新提交审批（流程实例 ID：${instance.id}）`);
  } catch (error) {
    flowActionError.value =
      error instanceof ApiError || error instanceof Error ? error.message : '重新提交失败，请稍后重试';
  } finally {
    flowActionBusy.value = false;
  }
}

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
  const source = currentValues();
  for (const field of visibleFields.value) {
    const raw = source[field.name];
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
      // 用户/部门默认单选；角色默认多选（显式 multiple=false 为单选）
      if (field.type === 'rolePicker' ? field.multiple !== false : field.multiple === true) {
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
 * 保存记录（新增或更新）：默认做前端必填/规则校验（form-create api.validate → el-form）；草稿（draft）跳过前端校验。
 * 成功返回保存后的记录（供脚本 api.submit / api.saveDraft 返回），失败返回 undefined 并展示错误提示。
 */
async function handleSubmit(
  options: { validate?: boolean; draft?: boolean; completeTab?: boolean } = {},
): Promise<FormRecordItem | undefined> {
  if (!form.value || !formId.value || saving.value) return undefined;
  errorMessage.value = '';
  savedTip.value = '';
  if (options.validate !== false) {
    const api = fapi.value;
    if (api) {
      const valid = await api
        .validate()
        .then(() => true)
        .catch(() => false);
      if (!valid) return undefined;
    }
  }
  saving.value = true;
  try {
    const wasNew = activeRecordId.value === null;
    const payload = buildPayload();
    const draft = options.draft === true;
    const actionOptions =
      actionMenuId.value !== null || draft
        ? { menuId: actionMenuId.value ?? undefined, draft: draft || undefined }
        : undefined;
    const saved = wasNew
      ? await createRecord(formId.value, payload, actionOptions)
      : await updateRecord(formId.value, activeRecordId.value as number, payload, actionOptions);
    activeRecordId.value = saved.id;
    activeFlowStatus.value = saved.flowStatus;
    activeFlowInstanceId.value = saved.flowInstanceId;
    // 以保存后的记录回填：流水号生成结果与业务组件回显名称（<列名>Name / <列名>Title）立即生效
    fillFromRecord(saved as Record<string, unknown>);
    savedTip.value = `保存成功（记录 ID：${saved.id}）`;
    ElMessage.success('保存成功');
    // 表单事件 onSubmit：保存成功后执行（复用用户脚本执行器与 api/ctx；失败仅提示不撤销已保存记录）
    await runFormEvent('onSubmit');
    if (options.completeTab !== false) {
      // 草稿矩阵：开启草稿的表单绑定流程新建保存后，当前标签原地转为详情（不新开/不关闭标签）
      const turnToDetail =
        wasNew && draft && boundFlows.value.length > 0 && draftEnabled.value && props.viewEdit !== true;
      if (turnToDetail) {
        desktop.updateFormTab(tabContext.value.menuId, tabContext.value.tabId, formId.value, form.value.name, {
          recordId: saved.id,
        });
        desktop.notifyTabSaved(tabContext.value.menuId, tabContext.value.tabId, {
          kind: 'form',
          formId: formId.value,
          recordId: saved.id,
        });
      } else {
        // 标签上下文内联动：关闭对应子标签（根标签不关闭）并通知同窗口父列表刷新（同一表单的数据变更）
        desktop.completeTab(tabContext.value.menuId, tabContext.value.tabId, {
          formId: formId.value,
          recordId: saved.id,
        });
      }
    }
    return saved;
  } catch (error) {
    errorMessage.value = error instanceof ApiError || error instanceof Error ? error.message : '保存失败，请稍后重试';
    return undefined;
  } finally {
    saving.value = false;
  }
}

/** 分步表单（stepForm）：下一步前校验当前步骤已挂载字段（未挂载步骤不参与校验） */
async function validateStepFields(): Promise<boolean> {
  const api = fapi.value;
  if (!api) return true;
  const valid = await api
    .validate()
    .then(() => true)
    .catch(() => false);
  return valid === true;
}

/** 保存草稿：跳过前端必填校验，后端按 draft 保存（flow_status 保持 none） */
async function handleSaveDraft(): Promise<FormRecordItem | undefined> {
  return handleSubmit({ validate: false, draft: true });
}

/**
 * 草稿矩阵「保存」：
 * - 视图编辑入口（#87）：纯保存（校验后普通保存，不发起/改变审批流程）；
 * - 无流程绑定：普通保存（保留必填校验，任何状态仅「保存」）；
 * - 绑定流程：保存永远产生草稿（跳过前端必填校验、后端 draft=1；新建保存后原地转详情）。
 */
async function handleSaveAction(): Promise<FormRecordItem | undefined> {
  if (props.viewEdit === true || boundFlows.value.length === 0) {
    return handleSubmit();
  }
  return handleSubmit({ validate: false, draft: true });
}

function handleReset(): void {
  resetValues();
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

/** 执行 `$FNX:` 函数脚本（rule on / option 表单事件）：注入 LingCraft api/ctx + self/args（与 form-create 契约一致） */
async function executeFnXScript(
  script: string,
  api: Record<string, unknown>,
  ctx: Readonly<Record<string, unknown>>,
  label: string,
  extra: RuntimeScriptExtra,
): Promise<boolean> {
  const text = script.trim();
  const body = text.startsWith('$FNX:') ? text.slice('$FNX:'.length) : text;
  try {
    const fn = new AsyncFnXConstructor('$inject', body);
    await fn({
      api,
      ctx,
      self: extra.self,
      args: extra.args ?? [],
    });
    return true;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    ElMessage.error({ message: `${label}执行失败：${detail}`, duration: 5000 });
    return false;
  }
}

/** 执行用户脚本（按钮脚本 / 组件事件脚本 / `$FNX:` 规则事件 / 表单事件共用同一执行器与表单 api、只读 ctx） */
async function runScript(script: string, label: string, extra: RuntimeScriptExtra = {}): Promise<boolean> {
  const api = buildFormScriptApi({
    menuId: renderMenuId.value,
    recordId: activeRecordId.value,
    user: auth.user,
    getValues: () => ({ ...currentValues() }),
    getValue: (field: string) => {
      const engine = fapi.value;
      if (engine) return engine.getValue(field);
      return formData.value[field];
    },
    setValue: (field: string, value: unknown) => setRuntimeValue(field, value),
    submit: () => handleSubmit(),
    saveDraft: () => handleSaveDraft(),
    reset: () => handleReset(),
    openForm: (target, params) => openFormFromScript(target, params),
    openView: (target, params) => openViewFromScript(target, params),
  });
  const scriptCtx = buildFormScriptCtx({
    menuId: renderMenuId.value,
    recordId: activeRecordId.value,
    user: auth.user,
  });
  if (script.trim().startsWith('$FNX:')) {
    return executeFnXScript(script, api, scriptCtx, label, extra);
  }
  // 事件函数源码（function onClick($inject){...} / async）→ $FNX 函数体执行
  if (/^\s*(?:async\s+)?function\s+[A-Za-z_$][\w$]*\s*\(\s*\$inject\s*\)\s*\{[\s\S]*\}\s*$/.test(script.trim())) {
    return executeFnXScript(eventScriptToFnX(script), api, scriptCtx, label, extra);
  }
  // 旧派生读模型脚本（fnxToLegacyScript）：(async function($inject){ ... }).call(this, { api, ctx });
  const legacyFnX = /^\(async function\(\$inject\)\{\n([\s\S]*)\n\}\)\.call\(this, \{ api, ctx \}\);?$/.exec(
    script.trim(),
  );
  if (legacyFnX) {
    return executeFnXScript(`$FNX:${legacyFnX[1]}`, api, scriptCtx, label, extra);
  }
  const result = await executeUserScript(script, api, scriptCtx, { label });
  return result.ok;
}

/** 表单级事件（onSubmit/onReset）：优先 option 的 `$FNX:` 脚本，旧 settings.events 脚本体兜底；防重入 */
let formEventRunning = false;

const runtimeFormEvents = computed(
  () => buildRuntimeOption({ option: form.value?.option, settings: formSettings.value }).events,
);

async function runFormEvent(name: 'onSubmit' | 'onReset'): Promise<void> {
  if (formEventRunning) return;
  const scripts = runtimeFormEvents.value[name];
  if (!scripts.length) return;
  formEventRunning = true;
  try {
    for (const script of scripts) {
      await runScript(script, `表单「${name}」事件`);
    }
  } finally {
    formEventRunning = false;
  }
}

/**
 * 运行时规则（服务端 rule JSON 预处理后的 form-create rule；字段元数据用于必填/样式/默认值/可见性）。
 * 使用 ref 保存（Vue 深度响应式包装），使 form-create 内部 watcher（值/联动/校验）随 rule.value 变化触发。
 */
const runtimeRule = ref<FormRuleNode[]>([]);

function rebuildRuntimeRule(loaded: FormItem): void {
  linkageRules.value = collectLinkageRules(loaded.rule ?? []);
  runtimeRule.value = buildRuntimeRules({
    rule: loaded.rule ?? [],
    fields: loaded.fields ?? [],
    bridge: {
      runScript: (script: string, label: string, extra?: RuntimeScriptExtra) => runScript(script, label, extra),
    },
  });
  baseDisabledFields.value = collectBaseDisabledFields(runtimeRule.value);
  appliedLinkage = {};
}

/** form-create 规则加载/挂载完成：按初始值应用联动（隐藏字段卸载、禁用字段只读） */
function handleRuntimeMounted(): void {
  void nextTick(() => applyLinkageStates(true));
}

/** 运行时 option（form-create 表单配置：标签位置/宽度/尺寸/必填星号/校验提示；隐藏原生提交/重置按钮） */
const runtimeOption = computed<Record<string, unknown>>(
  () => buildRuntimeOption({ option: form.value?.option, settings: formSettings.value }).option,
);

/**
 * 提交（提交审批）按钮显隐（#88 草稿矩阵）：
 * 有绑定流程且具备 submit 按钮权限；开启草稿时新建仅「保存」，保存原地转详情（已有记录）后才显示「提交」；
 * 关闭草稿时新建直接显示「提交」；无流程/只读/视图编辑入口不显示。
 */
const showApprovalControls = computed(
  () =>
    props.viewEdit !== true &&
    !isReadOnly.value &&
    boundFlows.value.length > 0 &&
    canSubmitApproval.value &&
    (activeRecordId.value !== null || !draftEnabled.value),
);

/**
 * 提交（提交审批）：
 * - 视图编辑入口为纯保存：不发起审批，按普通保存处理；
 * - 无流程绑定/无提交权限：按保存处理；
 * - 绑定流程：先按当前表单值校验并保存（新记录关闭草稿直接提交一步完成；已有草稿详情提交前同步最新值），
 *   再发起审批；保存/校验失败则不发起流程。
 */
async function handleSubmitWithApproval(): Promise<void> {
  if (props.viewEdit === true || boundFlows.value.length === 0 || !canSubmitApproval.value) {
    await handleSubmit();
    return;
  }
  // 绑定字段为空时在保存前阻断提交并提示（不产生无审批人的记录保存）
  const boundError = validateBoundInitiatorFields(boundInitiatorNodes.value, form.value?.fields ?? [], currentValues());
  if (boundError) {
    errorMessage.value = boundError;
    savedTip.value = '';
    return;
  }
  const saved = await handleSubmit({ validate: true, draft: false, completeTab: false });
  if (!saved) return;
  await handleSubmitApproval();
}

/** 标准按钮内置语义（按表单运行时上下文）：保存 / 保存草稿 / 提交 / 重置 */
async function runStandardFormAction(action: string | null, label: string): Promise<void> {
  switch (action) {
    case 'save':
      await handleSaveAction();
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

/** 按钮业务组件点击（底部动作区节点）：标准动作走内置语义，内联自定义按钮执行点击事件脚本，旧目录自定义按钮执行定义脚本 */
async function handleLayoutButtonClick(node: FormButtonLayoutNode): Promise<void> {
  const display = resolveButtonDisplay(
    node,
    buttonCatalog.value,
    renderMenuId.value,
    (code) => auth.hasButton(code),
    customButtonMenuIds.value,
  );
  if (!display) {
    return;
  }
  const clickScript = node.events?.click;
  if (display.button) {
    // 旧按钮目录引用（兼容 v2）：标准按钮走内置语义 / 自定义按钮执行定义脚本，然后执行节点点击事件
    if (display.custom) {
      if (display.script && display.script.trim()) {
        await runScript(display.script, `按钮「${display.label}」`);
      }
    } else {
      await runStandardFormAction(display.action, display.label);
    }
    if (clickScript && clickScript.trim()) {
      await runScript(clickScript, `按钮「${display.label}」点击事件`);
    }
    return;
  }
  if (display.key) {
    // 内联自定义按钮：点击事件为 rule on.click（或节点事件）脚本
    if (clickScript && clickScript.trim()) {
      await runScript(clickScript, `按钮「${display.label}」点击事件`);
    } else {
      ElMessage.info('该按钮未配置点击事件');
    }
    return;
  }
  // 内联标准动作按钮
  await runStandardFormAction(display.action, display.label);
  if (clickScript && clickScript.trim()) {
    await runScript(clickScript, `按钮「${display.label}」点击事件`);
  }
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
  const boundError = validateBoundInitiatorFields(boundInitiatorNodes.value, form.value?.fields ?? [], currentValues());
  if (boundError) {
    errorMessage.value = boundError;
    return;
  }
  // 发起人自选节点（未绑定字段）：提交前必须为每个节点选择至少一名审批人
  const approverSelectionsPayload: Record<string, number[]> = {};
  for (const node of manualInitiatorNodes.value) {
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
      approverSelections: manualInitiatorNodes.value.length > 0 ? approverSelectionsPayload : undefined,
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

// ---------- 运行时上下文（provide 给 form-create 渲染的自定义组件） ----------
watch(
  () => formId.value,
  (value) => {
    runtimeState.formId = value;
  },
  { immediate: true },
);
watch(
  () => activeRecordId.value,
  (value) => {
    runtimeState.recordId = value;
  },
  { immediate: true },
);
watch(
  () => activeFlowInstanceId.value,
  (value) => {
    runtimeState.flowInstanceId = value;
  },
  { immediate: true },
);
watch(
  () => isReadOnly.value,
  (value) => {
    runtimeState.readOnly = value;
  },
  { immediate: true },
);
watch(
  formData,
  (value) => {
    runtimeState.values = value;
  },
  { immediate: true },
);

provide(FORM_RUNTIME_KEY, {
  state: runtimeState,
  fields: fieldMap,
  options,
  displays,
  buttons: buttonCatalog,
  buttonMenuId: renderMenuId,
  customButtonMenuIds,
  hasButton: (code: string) => auth.hasButton(code),
  setValue: (name: string, value: unknown) => setRuntimeValue(name, value),
  setDisplay: (name: string, value: string | null) => {
    displays[name] = value;
  },
  runScript: (script: string, label: string, extra?: RuntimeScriptExtra) => runScript(script, label, extra),
  runStandardAction: (action: string | null, label: string) => runStandardFormAction(action, label),
  validateCurrent: () => validateStepFields(),
  submitWithApproval: () => handleSubmitWithApproval(),
} as FormRuntimeContext);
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
        v-if="flowActionError"
        :title="flowActionError"
        type="error"
        show-icon
        :closable="false"
        class="runtime-alert"
        data-testid="runtime-flow-action-error"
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
        :title="readOnlyTip"
        type="warning"
        show-icon
        :closable="false"
        class="runtime-alert"
        :data-testid="readOnlyTipTestId"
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

      <div class="runtime-form" data-testid="form-runtime-form">
        <component
          :is="FormCreateComponent"
          v-model="formData"
          v-model:api="fapi"
          :rule="runtimeRule"
          :option="runtimeOption"
          :disabled="isReadOnly"
          @mounted="handleRuntimeMounted"
        />
        <div v-if="showDetailFlowActions" class="runtime-flow-actions" data-testid="runtime-flow-actions">
          <template v-if="showDetailApproveActions">
            <el-button
              v-for="(button, index) in detailFlowActionButtons"
              :key="`runtime-flow-action-${button.edgeId}-${index}`"
              :type="button.targetNodeType === 'start' ? 'danger' : 'primary'"
              :plain="button.targetNodeType === 'start'"
              :loading="flowActionBusy"
              :title="button.targetNodeName ? `流转至：${button.targetNodeName}` : undefined"
              data-testid="runtime-flow-action-btn"
              :data-edge-id="button.edgeId"
              :data-target-node-id="button.targetNodeId"
              :data-target-node-type="button.targetNodeType"
              @click="requestDetailApprove(button)"
            >
              <el-icon v-if="button.icon" class="runtime-button-icon">
                <component :is="elementIconComponent(button.icon)" />
              </el-icon>
              <span>{{ button.label || button.name }}</span>
              <span v-if="showDetailTargetSuffix(button)" class="runtime-flow-target"
                >→ {{ button.targetNodeName }}</span
              >
            </el-button>
          </template>
          <template v-if="showDetailTransferAction">
            <span class="runtime-transfer-label">转交给</span>
            <UserPickerTrigger
              v-model="transferUserId"
              class="runtime-approver-select"
              dialog-title="选择转交接收人"
              placeholder="选择接收人"
              testid="runtime-transfer-user-select"
            />
            <el-button
              plain
              :loading="flowActionBusy"
              data-testid="runtime-transfer-submit"
              @click="requestDetailTransfer"
            >
              转交
            </el-button>
          </template>
          <el-button
            v-for="taskId in detailTransferRevokeTaskIds"
            :key="`runtime-transfer-revoke-${taskId}`"
            plain
            :loading="flowActionBusy"
            data-testid="runtime-transfer-revoke-btn"
            :data-task-id="taskId"
            @click="requestDetailTransferRevoke(taskId)"
          >
            撤回转交
          </el-button>
          <el-button
            v-for="taskId in detailTransferReturnTaskIds"
            :key="`runtime-transfer-return-${taskId}`"
            plain
            :loading="flowActionBusy"
            data-testid="runtime-transfer-return-btn"
            :data-task-id="taskId"
            @click="requestDetailTransferReturn(taskId)"
          >
            退回转交人
          </el-button>
          <el-button
            v-if="showDetailWithdrawAction"
            type="danger"
            plain
            :loading="flowActionBusy"
            data-testid="runtime-flow-withdraw-btn"
            @click="handleDetailWithdraw"
          >
            撤回
          </el-button>
          <el-button
            v-for="taskId in detailWithdrawApproveTaskIds"
            :key="`runtime-withdraw-approve-${taskId}`"
            type="warning"
            plain
            :loading="flowActionBusy"
            data-testid="runtime-flow-withdraw-approve-btn"
            :data-task-id="taskId"
            @click="handleDetailWithdrawApprove(taskId)"
          >
            撤回审批
          </el-button>
          <template v-if="showDetailResubmitAction">
            <template v-for="node in manualResubmitNodes" :key="`runtime-resubmit-node-${node.nodeId}`">
              <UserPickerTrigger
                v-model="approverSelections[node.nodeId]"
                class="runtime-approver-select"
                multiple
                :dialog-title="`为「${node.nodeName}」选择审批人`"
                :placeholder="`为「${node.nodeName}」选择审批人`"
                :testid="`runtime-resubmit-approver-select-${node.nodeId}`"
              />
            </template>
            <el-button
              type="warning"
              :loading="flowActionBusy"
              data-testid="runtime-flow-resubmit-btn"
              @click="handleDetailResubmit"
            >
              重新提交
            </el-button>
          </template>
        </div>
        <div class="runtime-actions">
          <template v-if="!isReadOnly">
            <el-button
              v-for="(entry, index) in footerButtonEntries"
              :key="index"
              :type="elButtonType(entry.display.buttonStyle)"
              :data-testid="`runtime-button-${entry.display.testId}`"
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
            <template v-for="node in manualInitiatorNodes" :key="node.nodeId">
              <UserPickerTrigger
                v-model="approverSelections[node.nodeId]"
                class="runtime-approver-select"
                multiple
                :dialog-title="`为「${node.nodeName}」选择审批人`"
                :placeholder="`为「${node.nodeName}」选择审批人`"
                :testid="`runtime-approver-select-${node.nodeId}`"
              />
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
      </div>
    </template>

    <ApprovalCommentDialog
      v-model="commentDialogVisible"
      :node-name="flowDetail?.instance.currentNodeName"
      :action-label="pendingDetailActionLabel"
      @confirm="confirmDetailComment"
      @skip="skipDetailComment"
    />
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
  flex-wrap: wrap;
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
  box-sizing: border-box;
  width: 100%;
  padding: 16px 18px 18px;
  border: 1px solid var(--lc-border);
  border-radius: var(--lc-radius-lg);
  background: var(--lc-surface);
}

.runtime-flow-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  margin-top: 12px;
}

.runtime-flow-target {
  margin-left: 4px;
  font-size: 11px;
  opacity: 0.85;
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

.runtime-transfer-label {
  font-size: 12px;
  color: var(--lc-text-3);
}
</style>
