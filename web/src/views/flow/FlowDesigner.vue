<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import { ElMessage } from 'element-plus';
import LogicFlow, {
  CircleNode,
  CircleNodeModel,
  DiamondNode,
  DiamondNodeModel,
  PolylineEdge,
  PolylineEdgeModel,
  RectNode,
  RectNodeModel,
} from '@logicflow/core';
import '@logicflow/core/es/style/index.css';
import ElementIconPicker from '@/components/ElementIconPicker.vue';
import { createFlow, fetchFlowDesignerOptions, updateFlow } from '@/api/flows';
import { ApiError } from '@/api/http';
import { useSettingsStore } from '@/stores/settings';
import { cssToken } from '@/utils/theme-tokens';
import type {
  ApproverConfig,
  CcConfig,
  ConditionLogic,
  ConditionOperator,
  FlowCondition,
  FlowConditionRule,
  FlowButtonOption,
  FlowDefinition,
  FlowDesignerContext,
  FlowEdge,
  FlowEdgeButton,
  FlowFormOption,
  FlowItem,
  FlowNode,
  FlowNodeType,
  FlowPayload,
  FlowRoleOption,
  FormField,
  FormUserOption,
  MultiMode,
} from '@/types/api';
import { CONDITION_OPERATOR_LABELS, conditionOperatorsForField } from './flow-format';
import { isListOperator, isValuelessOperator } from '../view/view-rules';

/**
 * 流程设计器：基于 LogicFlow 画布（ADR-0004）。
 * - 左侧调色板：可点击或拖入画布添加「开始 / 审批 / 抄送 / 条件分支 / 结束」节点，以及「连线」工具（依次点击起点、终点节点连线）；
 *   也可直接从节点锚点拖拽连线；
 * - 右侧属性面板：
 *   - 审批节点：节点名称、审批人类型（指定成员 / 指定角色 / 发起人部门负责人 / 发起人自选）、
 *     多人审批方式（会签 all / 或签 any）；
 *   - 抄送节点：节点名称、抄送人（指定成员 / 指定角色）；
 *   - 条件分支节点的出线：分支类型（条件分支 / 默认分支）、条件逻辑（AND / OR）与条件规则（字段 + 运算符 + 值）；
 * - 保存时提交流程名称、绑定表单与规范化 JSON DSL，由后端做结构校验（含条件字段/运算符与默认分支校验）。
 */
const props = defineProps<{
  flow: FlowItem | null;
  /** 表单上下文（从表单设计器「新建流程」进入）：预置绑定表单且不自行选表单 */
  contextForm?: FlowDesignerContext | null;
}>();

const emit = defineEmits<{
  (event: 'saved'): void;
  (event: 'cancel'): void;
}>();

const settings = useSettingsStore();

type ApproverType = ApproverConfig['type'];

const NODE_TYPE_TO_LF: Record<FlowNodeType, string> = {
  start: 'flow-start',
  approval: 'flow-approval',
  cc: 'flow-cc',
  condition: 'flow-condition',
  end: 'flow-end',
};

const DEFAULT_NODE_NAME: Record<FlowNodeType, string> = {
  start: '开始',
  approval: '审批',
  cc: '抄送',
  condition: '条件分支',
  end: '结束',
};

const DRAG_MIME = 'application/x-lingcraft-flow-node';

/** 节点外层 <g> 上的稳定定位属性（供样式与自动化测试定位画布节点；随节点文本/类型渲染） */
function outerNodeAttributes(type: FlowNodeType, text: unknown): Record<string, string> {
  const value =
    typeof text === 'string'
      ? text
      : text && typeof text === 'object' && typeof (text as { value?: unknown }).value === 'string'
        ? (text as { value: string }).value
        : '';
  return { 'data-testid': 'flow-node', 'data-node-type': type, 'data-node-name': value };
}

/**
 * 开始节点样式（圆形、哑光控制台：深绿底 + 翠绿描边）。
 * 画布节点/连线配色为 LogicFlow JS 调色板：在样式计算时读取 --lc-flow-* 语义令牌（随深/浅主题切换重绘）。
 */
class FlowStartModel extends CircleNodeModel {
  setAttributes(): void {
    this.r = 26;
  }
  getOuterGAttributes() {
    return { className: '', ...outerNodeAttributes('start', this.text) };
  }
  getNodeStyle() {
    return {
      ...super.getNodeStyle(),
      fill: cssToken('--lc-flow-start-fill'),
      stroke: cssToken('--lc-flow-start-stroke'),
      strokeWidth: 2,
    };
  }
  getTextStyle() {
    return { ...super.getTextStyle(), color: cssToken('--lc-flow-start-text'), fontSize: 12 };
  }
}
class FlowStartView extends CircleNode {}

/** 审批节点样式（圆角矩形、琥珀描边） */
class FlowApprovalModel extends RectNodeModel {
  setAttributes(): void {
    this.width = 120;
    this.height = 46;
    this.radius = 8;
  }
  getOuterGAttributes() {
    return { className: '', ...outerNodeAttributes('approval', this.text) };
  }
  getNodeStyle() {
    return {
      ...super.getNodeStyle(),
      fill: cssToken('--lc-flow-approval-fill'),
      stroke: cssToken('--lc-flow-approval-stroke'),
      strokeWidth: 2,
    };
  }
  getTextStyle() {
    return { ...super.getTextStyle(), color: cssToken('--lc-flow-approval-text'), fontSize: 13 };
  }
}
class FlowApprovalView extends RectNode {}

/** 抄送节点样式（胶囊形、紫罗兰描边） */
class FlowCcModel extends RectNodeModel {
  setAttributes(): void {
    this.width = 120;
    this.height = 46;
    this.radius = 23;
  }
  getOuterGAttributes() {
    return { className: '', ...outerNodeAttributes('cc', this.text) };
  }
  getNodeStyle() {
    return {
      ...super.getNodeStyle(),
      fill: cssToken('--lc-flow-cc-fill'),
      stroke: cssToken('--lc-flow-cc-stroke'),
      strokeWidth: 2,
    };
  }
  getTextStyle() {
    return { ...super.getTextStyle(), color: cssToken('--lc-flow-cc-text'), fontSize: 13 };
  }
}
class FlowCcView extends RectNode {}

/** 条件分支节点样式（菱形、靛蓝描边） */
class FlowConditionModel extends DiamondNodeModel {
  setAttributes(): void {
    this.rx = 62;
    this.ry = 36;
  }
  getOuterGAttributes() {
    return { className: '', ...outerNodeAttributes('condition', this.text) };
  }
  getNodeStyle() {
    return {
      ...super.getNodeStyle(),
      fill: cssToken('--lc-flow-condition-fill'),
      stroke: cssToken('--lc-flow-condition-stroke'),
      strokeWidth: 2,
    };
  }
  getTextStyle() {
    return { ...super.getTextStyle(), color: cssToken('--lc-flow-condition-text'), fontSize: 12 };
  }
}
class FlowConditionView extends DiamondNode {}

/** 结束节点样式（圆形、红色描边） */
class FlowEndModel extends CircleNodeModel {
  setAttributes(): void {
    this.r = 26;
  }
  getOuterGAttributes() {
    return { className: '', ...outerNodeAttributes('end', this.text) };
  }
  getNodeStyle() {
    return {
      ...super.getNodeStyle(),
      fill: cssToken('--lc-flow-end-fill'),
      stroke: cssToken('--lc-flow-end-stroke'),
      strokeWidth: 2,
    };
  }
  getTextStyle() {
    return { ...super.getTextStyle(), color: cssToken('--lc-flow-end-text'), fontSize: 12 };
  }
}
class FlowEndView extends CircleNode {}

/** 退回线样式（红色虚线、加粗加深）：从审批节点指向更早节点，声明驳回时允许退回的目标与按钮 */
class FlowReturnEdgeModel extends PolylineEdgeModel {
  getEdgeStyle() {
    return {
      ...super.getEdgeStyle(),
      stroke: cssToken('--lc-flow-return-stroke'),
      strokeDasharray: '8 4',
      strokeWidth: 3,
    };
  }
}
class FlowReturnEdgeView extends PolylineEdge {}

/** 判断画布连线是否为退回线（自定义边类型或 properties.edgeType = 'return'） */
function isReturnEdgeModel(model: { type?: string; properties?: unknown }): boolean {
  const props = (model.properties ?? {}) as { edgeType?: unknown };
  return props.edgeType === 'return' || model.type === 'flow-return';
}

interface SelectedNodeState {
  id: string;
  type: FlowNodeType;
  name: string;
  approverType: ApproverType;
  approverUserIds: number[];
  approverRoleIds: number[];
  multiMode: MultiMode;
  /** 抄送节点：抄送人类型（指定成员 user / 指定角色 role）与选中项 */
  recipientType: 'user' | 'role';
  recipientUserIds: number[];
  recipientRoleIds: number[];
}

/** 条件规则编辑草稿：between 用 value（起）+ valueEnd（止）；in/notIn 用 value（字符串数组）；isNull/notNull 无值；其余用 value（字符串或开关布尔值） */
interface ConditionRuleDraft {
  field: string;
  operator: ConditionOperator | '';
  value: string | boolean | string[] | undefined;
  valueEnd: string | undefined;
}

interface SelectedEdgeState {
  id: string;
  sourceNodeId: string;
  targetNodeId: string;
  /** 是否为退回线（审批节点指向更早节点；不可配置条件，驳回时可退回对应目标） */
  isReturn: boolean;
  /** 出线起点是否为条件分支节点（仅条件分支节点的出线可配置条件/默认分支） */
  fromCondition: boolean;
  /** 出线起点是否为审批节点（可绑定审批按钮；多条普通出线为人工分支） */
  fromApproval: boolean;
  branchMode: 'default' | 'condition';
  logic: ConditionLogic;
  rules: ConditionRuleDraft[];
  /** 按钮配置草稿：buttonId 引用按钮目录（null 使用默认按钮）；label 本地改名（空串无覆盖）；icon 为 null 跟随目录图标 */
  buttonId: number | null;
  buttonLabel: string;
  buttonCustomIcon: boolean;
  buttonIcon: string;
  buttonVisible: boolean;
}

const name = ref(props.flow?.name ?? '');
const formId = ref<number | null>(props.flow?.formId ?? props.contextForm?.formId ?? null);
const forms = ref<FlowFormOption[]>([]);
const users = ref<FormUserOption[]>([]);
const roles = ref<FlowRoleOption[]>([]);
const buttons = ref<FlowButtonOption[]>([]);
const saving = ref(false);
const errorMessage = ref('');
const hint = ref('');
const canvasRef = ref<HTMLDivElement | null>(null);
const lfRef = shallowRef<LogicFlow | null>(null);

const selectedNode = ref<SelectedNodeState | null>(null);
const selectedEdge = ref<SelectedEdgeState | null>(null);
const nodeNameDraft = ref('');
const edgeMode = ref(false);
const returnEdgeMode = ref(false);
const edgeSourceId = ref<string | null>(null);

let resizeObserver: ResizeObserver | null = null;

/** 绑定表单的字段元数据（条件分支字段/运算符候选项） */
const currentFields = computed<FormField[]>(() => forms.value.find((form) => form.id === formId.value)?.fields ?? []);

function fieldOf(fieldName: string): FormField | undefined {
  return currentFields.value.find((field) => field.name === fieldName);
}

function operatorOptionsOf(fieldName: string): ConditionOperator[] {
  return conditionOperatorsForField(fieldOf(fieldName));
}

/** 选项类字段（radio/select，及多选的 contains/notContains/in/notIn）用下拉选择条件值 */
function isOptionValueField(field: FormField | undefined, operator: ConditionOperator | ''): boolean {
  if (!field) return false;
  if (field.type === 'radio' || field.type === 'select') return true;
  if (field.type === 'checkbox' || field.type === 'multiSelect') {
    return operator === 'contains' || operator === 'notContains' || operator === 'in' || operator === 'notIn';
  }
  return false;
}

/** 无值运算符：isNull / notNull（条件值无需填写） */
function isValuelessConditionOperator(operator: ConditionOperator | ''): boolean {
  return operator !== '' && isValuelessOperator(operator);
}

/** 集合值运算符：in / notIn（多选控件，提交为数组） */
function isMultiValueConditionOperator(operator: ConditionOperator | ''): boolean {
  return operator !== '' && isListOperator(operator);
}

function lfTypeToNodeType(type: string): FlowNodeType {
  if (type === 'flow-start') return 'start';
  if (type === 'flow-cc') return 'cc';
  if (type === 'flow-condition') return 'condition';
  if (type === 'flow-end') return 'end';
  return 'approval';
}

function toPositiveIds(raw: unknown): number[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((id): id is number => typeof id === 'number' && Number.isInteger(id) && id > 0);
}

function dedupeIds(ids: number[]): number[] {
  return Array.from(new Set(ids.filter((id) => Number.isInteger(id) && id > 0)));
}

function readApproverState(
  rawApprover: unknown,
  rawMultiMode: unknown,
): {
  approverType: ApproverType;
  approverUserIds: number[];
  approverRoleIds: number[];
  multiMode: MultiMode;
} {
  const config =
    rawApprover && typeof rawApprover === 'object'
      ? (rawApprover as { type?: unknown; userIds?: unknown; roleIds?: unknown })
      : null;
  const type = config?.type;
  // 兼容旧版定义别名 users → user；multiMode 旧别名 any → or、all → and（缺省 or 或签）
  const normalizedType = type === 'users' ? 'user' : type;
  const approverType: ApproverType =
    normalizedType === 'user' ||
    normalizedType === 'role' ||
    normalizedType === 'deptLeader' ||
    normalizedType === 'initiatorSelect'
      ? normalizedType
      : 'user';
  return {
    approverType,
    approverUserIds: toPositiveIds(config?.userIds),
    approverRoleIds: toPositiveIds(config?.roleIds),
    multiMode: rawMultiMode === 'and' || rawMultiMode === 'all' ? 'and' : 'or',
  };
}

function buildApproverPayload(node: SelectedNodeState): ApproverConfig {
  if (node.approverType === 'user') {
    return { type: 'user', userIds: dedupeIds(node.approverUserIds) };
  }
  if (node.approverType === 'role') {
    return { type: 'role', roleIds: dedupeIds(node.approverRoleIds) };
  }
  return { type: node.approverType };
}

/** 读取抄送节点抄送人配置（指定成员 / 指定角色） */
function readCcState(rawRecipients: unknown): {
  recipientType: 'user' | 'role';
  recipientUserIds: number[];
  recipientRoleIds: number[];
} {
  const config =
    rawRecipients && typeof rawRecipients === 'object'
      ? (rawRecipients as { type?: unknown; userIds?: unknown; roleIds?: unknown })
      : null;
  return {
    recipientType: config?.type === 'role' ? 'role' : 'user',
    recipientUserIds: toPositiveIds(config?.userIds),
    recipientRoleIds: toPositiveIds(config?.roleIds),
  };
}

function buildCcPayload(node: SelectedNodeState): CcConfig {
  if (node.recipientType === 'role') {
    return { type: 'role', roleIds: dedupeIds(node.recipientRoleIds) };
  }
  return { type: 'user', userIds: dedupeIds(node.recipientUserIds) };
}

function emptyRuleDraft(): ConditionRuleDraft {
  return { field: '', operator: '', value: undefined, valueEnd: undefined };
}

function readRuleDraft(rule: FlowConditionRule): ConditionRuleDraft {
  if (rule.operator === 'between' && Array.isArray(rule.value)) {
    return {
      field: rule.field,
      operator: 'between',
      value: rule.value[0] === undefined || rule.value[0] === null ? '' : String(rule.value[0]),
      valueEnd: rule.value[1] === undefined || rule.value[1] === null ? '' : String(rule.value[1]),
    };
  }
  if (isListOperator(rule.operator)) {
    return {
      field: rule.field,
      operator: rule.operator,
      value: Array.isArray(rule.value)
        ? rule.value.map((item) => (item === undefined || item === null ? '' : String(item)))
        : [],
      valueEnd: undefined,
    };
  }
  if (isValuelessOperator(rule.operator)) {
    return { field: rule.field, operator: rule.operator, value: undefined, valueEnd: undefined };
  }
  const rawValue = rule.value;
  if (typeof rawValue === 'boolean') {
    return { field: rule.field, operator: rule.operator, value: rawValue, valueEnd: undefined };
  }
  return {
    field: rule.field,
    operator: rule.operator,
    value: rawValue === undefined || rawValue === null ? '' : String(rawValue),
    valueEnd: undefined,
  };
}

/** 由连线条件草稿构造提交给后端的结构化条件（值原样提交，由后端按字段类型规范化校验） */
function buildConditionPayload(edge: SelectedEdgeState): FlowCondition {
  const rules = edge.rules.map((rule) => {
    if (isValuelessConditionOperator(rule.operator)) {
      return { field: rule.field, operator: rule.operator, value: null };
    }
    if (isMultiValueConditionOperator(rule.operator)) {
      return { field: rule.field, operator: rule.operator, value: Array.isArray(rule.value) ? rule.value : [] };
    }
    if (rule.operator === 'between') {
      return {
        field: rule.field,
        operator: 'between',
        value: [rule.value === undefined ? null : rule.value, rule.valueEnd === undefined ? null : rule.valueEnd],
      };
    }
    return {
      field: rule.field,
      operator: rule.operator,
      value: rule.value === undefined ? null : rule.value,
    };
  });
  return { logic: edge.logic, rules: rules as FlowCondition['rules'] };
}

function readNodeText(raw: unknown): string {
  if (typeof raw === 'string') return raw;
  if (raw && typeof raw === 'object') {
    const value = (raw as { value?: unknown }).value;
    if (typeof value === 'string') return value;
  }
  return '';
}

function existingNodeNames(): Set<string> {
  const lf = lfRef.value;
  const names = new Set<string>();
  if (!lf) return names;
  for (const model of lf.graphModel.nodes) {
    names.add(readNodeText(model.text).trim());
  }
  return names;
}

function nextNodeName(type: FlowNodeType): string {
  const base = DEFAULT_NODE_NAME[type];
  const used = existingNodeNames();
  if (!used.has(base)) return base;
  let index = 2;
  while (used.has(`${base}${index}`)) index += 1;
  return `${base}${index}`;
}

/** 点击调色板新增节点：按节点数量自动错开摆放，便于画布上一次排开 */
function nextNodePosition(): { x: number; y: number } {
  const lf = lfRef.value;
  const count = lf ? lf.graphModel.nodes.length : 0;
  return { x: 80 + count * 140, y: 150 };
}

function addNode(type: FlowNodeType, position?: { x: number; y: number }): void {
  const lf = lfRef.value;
  if (!lf) return;
  const pos = position ?? nextNodePosition();
  const nodeName = nextNodeName(type);
  const properties =
    type === 'approval'
      ? { approver: { type: 'user', userIds: [] as number[] }, multiMode: 'or' }
      : type === 'cc'
        ? { recipients: { type: 'user', userIds: [] as number[] } }
        : {};
  const model = lf.addNode({
    type: NODE_TYPE_TO_LF[type],
    x: pos.x,
    y: pos.y,
    text: nodeName,
    properties,
  });
  selectNode(model.id);
  hint.value = '';
}

function clearSelection(): void {
  selectedNode.value = null;
  selectedEdge.value = null;
  nodeNameDraft.value = '';
  lfRef.value?.clearSelectElements();
}

function selectNode(id: string): void {
  const lf = lfRef.value;
  if (!lf) return;
  const model = lf.getNodeModelById(id);
  if (!model) return;
  const type = lfTypeToNodeType(model.type);
  lf.clearSelectElements();
  lf.selectElementById(id);
  selectedEdge.value = null;
  const props = (model.properties ?? {}) as { approver?: unknown; multiMode?: unknown; recipients?: unknown };
  const approverState = readApproverState(props.approver, props.multiMode);
  const ccState = readCcState(props.recipients);
  selectedNode.value = {
    id,
    type,
    name: readNodeText(model.text),
    ...approverState,
    ...ccState,
  };
  nodeNameDraft.value = selectedNode.value.name;
}

function selectEdge(id: string): void {
  const lf = lfRef.value;
  if (!lf) return;
  const model = lf.getEdgeModelById(id);
  if (!model) return;
  lf.clearSelectElements();
  lf.selectElementById(id);
  selectedNode.value = null;
  const source = lf.getNodeModelById(model.sourceNodeId);
  const sourceType = source ? lfTypeToNodeType(source.type) : null;
  const isReturn = isReturnEdgeModel(model);
  const fromCondition = !isReturn && sourceType === 'condition';
  const fromApproval = sourceType === 'approval';
  const props = (model.properties ?? {}) as { condition?: FlowCondition | null; button?: FlowEdgeButton | null };
  const condition = fromCondition && props.condition ? props.condition : null;
  const button = props.button ?? null;
  selectedEdge.value = {
    id,
    sourceNodeId: model.sourceNodeId,
    targetNodeId: model.targetNodeId,
    isReturn,
    fromCondition,
    fromApproval,
    branchMode: condition ? 'condition' : 'default',
    logic: condition?.logic === 'or' ? 'or' : 'and',
    rules:
      condition && Array.isArray(condition.rules) && condition.rules.length > 0
        ? condition.rules.map(readRuleDraft)
        : [emptyRuleDraft()],
    buttonId: button?.buttonId ?? null,
    buttonLabel: button?.label ?? '',
    buttonCustomIcon: button?.icon !== null && button?.icon !== undefined,
    buttonIcon: button?.icon ?? '',
    buttonVisible: button?.visible ?? true,
  };
}

function applyNodeName(): void {
  const lf = lfRef.value;
  const current = selectedNode.value;
  if (!lf || !current) return;
  const next = nodeNameDraft.value.trim() || DEFAULT_NODE_NAME[current.type];
  nodeNameDraft.value = next;
  lf.updateText(current.id, next);
  current.name = next;
}

/** 应用审批节点配置（审批人类型与多人审批方式）到画布节点属性 */
function applyApproverConfig(): void {
  const lf = lfRef.value;
  const current = selectedNode.value;
  if (!lf || !current || current.type !== 'approval') return;
  current.approverUserIds = dedupeIds(current.approverUserIds);
  current.approverRoleIds = dedupeIds(current.approverRoleIds);
  lf.setProperties(current.id, {
    approver: buildApproverPayload(current),
    multiMode: current.multiMode === 'and' ? 'and' : 'or',
  });
}

/** 应用抄送节点配置（抄送人类型与选中项）到画布节点属性 */
function applyCcConfig(): void {
  const lf = lfRef.value;
  const current = selectedNode.value;
  if (!lf || !current || current.type !== 'cc') return;
  current.recipientUserIds = dedupeIds(current.recipientUserIds);
  current.recipientRoleIds = dedupeIds(current.recipientRoleIds);
  lf.setProperties(current.id, { recipients: buildCcPayload(current) });
}

/** 应用条件分支出线配置（默认分支 / 结构化条件）到画布连线属性 */
function applyEdgeCondition(): void {
  const lf = lfRef.value;
  const edge = selectedEdge.value;
  if (!lf || !edge || !edge.fromCondition) return;
  const condition = edge.branchMode === 'condition' ? buildConditionPayload(edge) : null;
  lf.setProperties(edge.id, { condition });
}

/** 由按钮配置草稿构造提交给后端的按钮配置（未选目录按钮且无本地覆盖时返回 null，表示使用默认按钮） */
function buildEdgeButtonPayload(edge: SelectedEdgeState): FlowEdgeButton | null {
  const label = edge.buttonLabel.trim();
  const customized = edge.buttonId !== null || label !== '' || edge.buttonCustomIcon || !edge.buttonVisible;
  if (!customized) return null;
  return {
    buttonId: edge.buttonId,
    label: label === '' ? null : label,
    icon: edge.buttonCustomIcon ? edge.buttonIcon : null,
    visible: edge.buttonVisible,
  };
}

/** 应用出线/退回线按钮配置（审批按钮 / 退回按钮）到画布连线属性 */
function applyEdgeButton(): void {
  const lf = lfRef.value;
  const edge = selectedEdge.value;
  if (!lf || !edge) return;
  if (!edge.isReturn && !edge.fromApproval) return;
  lf.setProperties(edge.id, { button: buildEdgeButtonPayload(edge) });
}

function onEdgeButtonIconChange(icon: string): void {
  if (!selectedEdge.value) return;
  selectedEdge.value.buttonIcon = icon;
  applyEdgeButton();
}

function onRuleFieldChange(rule: ConditionRuleDraft): void {
  const operators = operatorOptionsOf(rule.field);
  if (!rule.operator || !operators.includes(rule.operator as ConditionOperator)) {
    rule.operator = operators[0] ?? '';
  }
  rule.value = isMultiValueConditionOperator(rule.operator) ? [] : undefined;
  rule.valueEnd = undefined;
  applyEdgeCondition();
}

function onRuleOperatorChange(rule: ConditionRuleDraft): void {
  rule.valueEnd = undefined;
  if (rule.operator === 'between') {
    rule.value = undefined;
  } else if (isMultiValueConditionOperator(rule.operator)) {
    rule.value = Array.isArray(rule.value) ? rule.value : [];
  } else if (isValuelessConditionOperator(rule.operator)) {
    rule.value = undefined;
  } else if (typeof rule.value === 'boolean' || Array.isArray(rule.value)) {
    rule.value = undefined;
  }
  applyEdgeCondition();
}

function addRule(): void {
  if (!selectedEdge.value) return;
  selectedEdge.value.rules.push(emptyRuleDraft());
  applyEdgeCondition();
}

function removeRule(index: number): void {
  if (!selectedEdge.value) return;
  selectedEdge.value.rules.splice(index, 1);
  if (selectedEdge.value.rules.length === 0) {
    selectedEdge.value.rules.push(emptyRuleDraft());
  }
  applyEdgeCondition();
}

function deleteSelected(): void {
  const lf = lfRef.value;
  if (!lf) return;
  if (selectedNode.value) {
    lf.deleteNode(selectedNode.value.id);
    clearSelection();
    hint.value = '';
  } else if (selectedEdge.value) {
    lf.deleteEdge(selectedEdge.value.id);
    clearSelection();
  }
}

function toggleEdgeMode(): void {
  edgeMode.value = !edgeMode.value;
  returnEdgeMode.value = false;
  edgeSourceId.value = null;
  clearSelection();
  hint.value = edgeMode.value ? '连线模式：依次点击起点节点与终点节点' : '';
}

/** 退回线模式：先点击审批节点（起点），再点击更早的节点（审批节点或开始节点） */
function toggleReturnEdgeMode(): void {
  returnEdgeMode.value = !returnEdgeMode.value;
  edgeMode.value = false;
  edgeSourceId.value = null;
  clearSelection();
  hint.value = returnEdgeMode.value ? '退回线模式：先点击审批节点（起点），再点击更早的节点（终点）' : '';
}

/** 画布普通连线中 target 是否可沿普通连线正向到达 source（用于前端提示「更早节点」；保存以后端校验为准） */
function canReachForward(lf: LogicFlow, fromNodeId: string, toNodeId: string): boolean {
  const visited = new Set<string>([fromNodeId]);
  const queue: string[] = [fromNodeId];
  while (queue.length > 0) {
    const currentId = queue.shift()!;
    if (currentId === toNodeId) return true;
    for (const edge of lf.graphModel.edges) {
      if (edge.sourceNodeId !== currentId || isReturnEdgeModel(edge)) continue;
      if (!visited.has(edge.targetNodeId)) {
        visited.add(edge.targetNodeId);
        queue.push(edge.targetNodeId);
      }
    }
  }
  return false;
}

function handleReturnPick(nodeId: string): void {
  const lf = lfRef.value;
  if (!lf) return;
  const clicked = lf.getNodeModelById(nodeId);
  if (!clicked) return;
  if (edgeSourceId.value === null) {
    if (lfTypeToNodeType(clicked.type) !== 'approval') {
      hint.value = '退回线只能从审批节点出发，请点击审批节点';
      return;
    }
    edgeSourceId.value = nodeId;
    lf.clearSelectElements();
    lf.selectElementById(nodeId);
    hint.value = '退回线模式：请点击更早的目标节点（审批节点或开始节点）';
    return;
  }
  if (edgeSourceId.value === nodeId) {
    hint.value = '退回线不能连接节点自身，请点击另一个节点';
    return;
  }
  const sourceNodeId = edgeSourceId.value;
  const targetNodeId = nodeId;
  const targetType = lfTypeToNodeType(clicked.type);
  if (targetType !== 'start' && targetType !== 'approval') {
    hint.value = '退回线目标只能是更早的审批节点或开始节点';
    return;
  }
  if (!canReachForward(lf, targetNodeId, sourceNodeId)) {
    hint.value = '退回线目标必须是更早的节点（沿连线在审批节点之前的节点）';
    return;
  }
  const duplicated = lf.graphModel.edges.some(
    (edge) => edge.sourceNodeId === sourceNodeId && edge.targetNodeId === targetNodeId,
  );
  if (duplicated) {
    hint.value = '已存在相同连线，请选择其它节点';
    return;
  }
  lf.clearSelectElements();
  const created = lf.addEdge({
    type: 'flow-return',
    sourceNodeId,
    targetNodeId,
    properties: { edgeType: 'return' },
  });
  returnEdgeMode.value = false;
  edgeSourceId.value = null;
  hint.value = '';
  selectEdge(created.id);
}

function handleEdgePick(nodeId: string): void {
  const lf = lfRef.value;
  if (!lf) return;
  if (edgeSourceId.value === null) {
    edgeSourceId.value = nodeId;
    lf.clearSelectElements();
    lf.selectElementById(nodeId);
    hint.value = '连线模式：请点击终点节点';
    return;
  }
  if (edgeSourceId.value === nodeId) {
    hint.value = '连线不能连接节点自身，请点击另一个节点';
    return;
  }
  const sourceNodeId = edgeSourceId.value;
  const targetNodeId = nodeId;
  const duplicated = lf.graphModel.edges.some(
    (edge) => edge.sourceNodeId === sourceNodeId && edge.targetNodeId === targetNodeId,
  );
  if (duplicated) {
    hint.value = '已存在相同连线，请选择其它节点';
    return;
  }
  lf.clearSelectElements();
  const created = lf.addEdge({ type: 'polyline', sourceNodeId, targetNodeId });
  edgeMode.value = false;
  edgeSourceId.value = null;
  hint.value = '';
  // 新建连线自动选中：条件分支节点的出线可直接在右侧配置条件 / 默认分支
  selectEdge(created.id);
}

function onDragStart(event: DragEvent, type: FlowNodeType): void {
  if (!event.dataTransfer) return;
  event.dataTransfer.setData(DRAG_MIME, type);
  event.dataTransfer.effectAllowed = 'move';
}

function onDrop(event: DragEvent): void {
  const lf = lfRef.value;
  const rawType = event.dataTransfer?.getData(DRAG_MIME);
  if (
    !lf ||
    (rawType !== 'start' && rawType !== 'approval' && rawType !== 'cc' && rawType !== 'condition' && rawType !== 'end')
  )
    return;
  event.preventDefault();
  const point = lf.getPointByClient({ x: event.clientX, y: event.clientY }).canvasOverlayPosition;
  addNode(rawType, { x: Math.round(point.x), y: Math.round(point.y) });
}

/** 把流程定义（或空）转为 LogicFlow 初始图数据；坐标缺失（0,0）时按顺序自动排开 */
function definitionToGraphData(definition: FlowDefinition | null | undefined) {
  const autoPosition = (index: number) => ({ x: 80 + index * 140, y: 150 });
  const nodes = (definition?.nodes ?? []).map((node, index) => {
    const fallback = autoPosition(index);
    const useAuto = !node.x && !node.y;
    const properties =
      node.type === 'approval'
        ? {
            approver: node.approver ?? { type: 'user', userIds: [] },
            multiMode: node.multiMode ?? 'or',
          }
        : node.type === 'cc'
          ? { recipients: node.recipients ?? { type: 'user', userIds: [] } }
          : {};
    return {
      id: node.id,
      type: NODE_TYPE_TO_LF[node.type],
      x: useAuto ? fallback.x : node.x,
      y: useAuto ? fallback.y : node.y,
      text: node.name,
      properties,
    };
  });
  const edges = (definition?.edges ?? []).map((edge) => {
    if (edge.type === 'return') {
      return {
        id: edge.id,
        type: 'flow-return',
        sourceNodeId: edge.sourceNodeId,
        targetNodeId: edge.targetNodeId,
        properties: { edgeType: 'return', ...(edge.button ? { button: edge.button } : {}) },
      };
    }
    return {
      id: edge.id,
      type: 'polyline',
      sourceNodeId: edge.sourceNodeId,
      targetNodeId: edge.targetNodeId,
      properties: {
        ...(edge.condition ? { condition: edge.condition } : {}),
        ...(edge.button ? { button: edge.button } : {}),
      },
    };
  });
  return { nodes, edges };
}

/** 从画布读取当前流程定义（规范化白名单字段；审批人配置为可辨识联合类型；条件仅挂在条件分支出线上） */
function collectDefinition(lf: LogicFlow): FlowDefinition {
  const nodes: FlowNode[] = lf.graphModel.nodes.map((model) => {
    const type = lfTypeToNodeType(model.type);
    const node: FlowNode = {
      id: model.id,
      type,
      name: readNodeText(model.text).trim() || DEFAULT_NODE_NAME[type],
      x: Math.round(model.x),
      y: Math.round(model.y),
    };
    if (type === 'approval') {
      const props = (model.properties ?? {}) as { approver?: unknown; multiMode?: unknown };
      const state = readApproverState(props.approver, props.multiMode);
      const stateNode: SelectedNodeState = {
        id: model.id,
        type,
        name: node.name,
        ...state,
        ...readCcState(null),
      };
      node.approver = buildApproverPayload(stateNode);
      node.multiMode = state.multiMode;
    }
    if (type === 'cc') {
      const props = (model.properties ?? {}) as { recipients?: unknown };
      const state = readCcState(props.recipients);
      const stateNode: SelectedNodeState = {
        id: model.id,
        type,
        name: node.name,
        ...readApproverState(null, null),
        ...state,
      };
      node.recipients = buildCcPayload(stateNode);
    }
    return node;
  });
  const nodeTypeById = new Map(nodes.map((node) => [node.id, node.type]));
  const edges: FlowEdge[] = lf.graphModel.edges.map((model) => {
    const props = (model.properties ?? {}) as { condition?: FlowCondition | null; button?: FlowEdgeButton | null };
    if (isReturnEdgeModel(model)) {
      const returnEdge: FlowEdge = {
        id: model.id,
        sourceNodeId: model.sourceNodeId,
        targetNodeId: model.targetNodeId,
        type: 'return' as const,
      };
      if (props.button) {
        returnEdge.button = props.button;
      }
      return returnEdge;
    }
    const edge: FlowEdge = {
      id: model.id,
      sourceNodeId: model.sourceNodeId,
      targetNodeId: model.targetNodeId,
    };
    if (nodeTypeById.get(model.sourceNodeId) === 'condition') {
      if (props.condition) {
        edge.condition = props.condition;
      }
    } else if (nodeTypeById.get(model.sourceNodeId) === 'approval') {
      if (props.button) {
        edge.button = props.button;
      }
    }
    return edge;
  });
  return { version: 1, nodes, edges };
}

/** 流程画布网格配色：读取当前主题的 --lc-flow-grid 令牌 */
function readFlowGrid() {
  return {
    size: 20,
    visible: true,
    type: 'dot' as const,
    config: { color: cssToken('--lc-flow-grid'), thickness: 1 },
  };
}

/**
 * 流程画布主题（连线 / 锚点 / 文本 / 网格）：按当前主题从 --lc-* 与 --lc-flow-* 语义令牌取色；
 * 切换主题后调用 lf.setTheme(readFlowTheme()) 重绘画布与节点。
 */
function readFlowTheme() {
  const signal = cssToken('--lc-signal');
  const edge = cssToken('--lc-flow-edge');
  return {
    grid: readFlowGrid(),
    baseEdge: { stroke: edge, strokeWidth: 2 },
    polyline: { stroke: edge, strokeWidth: 2 },
    anchor: {
      stroke: signal,
      fill: cssToken('--lc-flow-anchor-fill'),
      r: 4,
      hover: { r: 8, fill: signal, fillOpacity: 0.35, stroke: signal },
    },
    anchorLine: { stroke: signal, strokeWidth: 2, strokeDasharray: '3,2' },
    edgeText: {
      color: cssToken('--lc-text-2'),
      fontSize: 12,
      textWidth: 100,
      overflowMode: 'default',
      background: { fill: cssToken('--lc-surface') },
    },
    nodeText: { color: cssToken('--lc-text'), fontSize: 12, overflowMode: 'default', lineHeight: 1.2 },
    snapline: { stroke: cssToken('--lc-border-strong'), strokeWidth: 1 },
  };
}

function initCanvas(): void {
  const container = canvasRef.value;
  if (!container) return;
  const lf = new LogicFlow({
    container,
    // 哑光控制台画布：点状网格 + 主题画布底（底色由 console.css 的 .lf-graph 兜底）
    grid: readFlowGrid(),
    edgeType: 'polyline',
    stopScrollGraph: true,
    stopZoomGraph: true,
    adjustEdge: false,
    textEdit: false,
    history: true,
  });
  // 连线 / 锚点 / 文本主题与当前主题令牌一致：常规连线为低饱和灰蓝，锚点与悬停为琥珀交互指示
  lf.setTheme(readFlowTheme() as unknown as Parameters<typeof lf.setTheme>[0]);
  lf.register({ type: 'flow-start', view: FlowStartView, model: FlowStartModel });
  lf.register({ type: 'flow-approval', view: FlowApprovalView, model: FlowApprovalModel });
  lf.register({ type: 'flow-cc', view: FlowCcView, model: FlowCcModel });
  lf.register({ type: 'flow-condition', view: FlowConditionView, model: FlowConditionModel });
  lf.register({ type: 'flow-end', view: FlowEndView, model: FlowEndModel });
  lf.register({ type: 'flow-return', view: FlowReturnEdgeView, model: FlowReturnEdgeModel });
  lf.on('node:click', (args: { data: { id: string } }) => {
    if (returnEdgeMode.value) {
      handleReturnPick(args.data.id);
      return;
    }
    if (edgeMode.value) {
      handleEdgePick(args.data.id);
      return;
    }
    selectNode(args.data.id);
  });
  lf.on('edge:click', (args: { data: { id: string } }) => {
    if (edgeMode.value) return;
    selectEdge(args.data.id);
  });
  lf.on('blank:click', () => {
    if (returnEdgeMode.value) {
      edgeSourceId.value = null;
      hint.value = '退回线模式：请点击审批节点（起点）';
      lf.clearSelectElements();
      return;
    }
    if (edgeMode.value) {
      edgeSourceId.value = null;
      hint.value = '连线模式：请点击起点节点';
      lf.clearSelectElements();
      return;
    }
    clearSelection();
  });
  lfRef.value = lf;
  // 必须先 render 挂载画布（空图也要 render 一次），之后 addNode/addEdge 才会响应式渲染
  const graphData = definitionToGraphData(props.flow?.definition ?? null);
  lf.render(graphData);
  if (graphData.nodes.length > 0) {
    lf.fitView(30, 30);
  }
}

async function loadOptions(): Promise<void> {
  try {
    const options = await fetchFlowDesignerOptions();
    forms.value = options.forms;
    users.value = options.users;
    roles.value = options.roles;
    buttons.value = options.buttons ?? [];
  } catch (error) {
    errorMessage.value = error instanceof ApiError ? error.message : '流程设计候选项加载失败';
  }
}

onMounted(async () => {
  await nextTick();
  initCanvas();
  const container = canvasRef.value;
  if (container && typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(() => {
      const lf = lfRef.value;
      if (lf && container.clientWidth > 0 && container.clientHeight > 0) {
        lf.resize(container.clientWidth, container.clientHeight);
      }
    });
    resizeObserver.observe(container);
  }
  await loadOptions();
});

// 主题切换：等待 html 主题类更新后重设 LogicFlow 主题（网格/连线/文本及自定义节点样式按新主题令牌重绘）
watch(
  () => settings.theme,
  async () => {
    await nextTick();
    const lf = lfRef.value;
    if (!lf) return;
    lf.setTheme(readFlowTheme() as unknown as Parameters<typeof lf.setTheme>[0]);
  },
);

/**
 * 安全销毁 LogicFlow 实例：@logicflow/core@2.0.14 的实例 destroy() 在清理末尾会调用
 * 不存在的实例方法 clearThemeMode()（该方法只存在于静态 LogicFlow.clearThemeMode），
 * 会抛 TypeError 中断卸载。销毁前为实例补一个空实现让 destroy() 完整执行，并兜底捕获异常，
 * 保证关闭窗口、返回列表、保存后返回都能正常卸载且不报错。
 */
function destroyCanvas(lf: LogicFlow | null): void {
  if (!lf) return;
  const target = lf as unknown as { clearThemeMode?: () => void };
  if (typeof target.clearThemeMode !== 'function') {
    target.clearThemeMode = () => undefined;
  }
  try {
    lf.destroy();
  } catch {
    // 已清空数据并卸载画布，销毁过程异常不应中断组件卸载
  }
}

onBeforeUnmount(() => {
  resizeObserver?.disconnect();
  resizeObserver = null;
  const lf = lfRef.value;
  lfRef.value = null;
  destroyCanvas(lf);
});

async function handleSave(): Promise<void> {
  const lf = lfRef.value;
  if (!lf || saving.value) return;
  errorMessage.value = '';
  const payload: FlowPayload = {
    name: name.value.trim(),
    formId: props.contextForm ? props.contextForm.formId : formId.value,
    definition: collectDefinition(lf),
  };
  saving.value = true;
  try {
    if (props.flow) {
      await updateFlow(props.flow.id, payload);
    } else {
      await createFlow(payload);
    }
    ElMessage.success('流程已保存');
    emit('saved');
  } catch (error) {
    errorMessage.value = error instanceof ApiError || error instanceof Error ? error.message : '保存失败，请稍后重试';
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <div class="flow-designer" data-testid="flow-designer">
    <header class="designer-header">
      <el-input
        v-model="name"
        class="name-input"
        size="small"
        placeholder="流程名称"
        maxlength="64"
        data-testid="flow-name-input"
      />
      <el-input
        v-if="contextForm"
        class="form-select"
        size="small"
        :model-value="`绑定表单：${contextForm.formName}`"
        disabled
        data-testid="flow-form-context"
      />
      <el-select
        v-else
        v-model="formId"
        class="form-select"
        size="small"
        filterable
        placeholder="绑定表单"
        data-testid="flow-form-select"
      >
        <el-option v-for="form in forms" :key="form.id" :label="form.name" :value="form.id" />
      </el-select>
      <div class="header-actions">
        <el-button type="primary" size="small" :loading="saving" data-testid="flow-save-btn" @click="handleSave">
          保存流程
        </el-button>
        <el-button size="small" data-testid="flow-cancel-btn" @click="emit('cancel')">返回列表</el-button>
      </div>
    </header>

    <el-alert
      v-if="errorMessage"
      :title="errorMessage"
      type="error"
      show-icon
      :closable="false"
      class="designer-alert"
      data-testid="flow-designer-error"
    />

    <div class="designer-body">
      <aside class="palette" data-testid="flow-palette">
        <div class="palette-title">节点</div>
        <button
          type="button"
          class="palette-item palette-start"
          draggable="true"
          data-testid="flow-palette-start"
          @dragstart="onDragStart($event, 'start')"
          @click="addNode('start')"
        >
          开始
        </button>
        <button
          type="button"
          class="palette-item palette-approval"
          draggable="true"
          data-testid="flow-palette-approval"
          @dragstart="onDragStart($event, 'approval')"
          @click="addNode('approval')"
        >
          审批
        </button>
        <button
          type="button"
          class="palette-item palette-cc"
          draggable="true"
          data-testid="flow-palette-cc"
          @dragstart="onDragStart($event, 'cc')"
          @click="addNode('cc')"
        >
          抄送
        </button>
        <button
          type="button"
          class="palette-item palette-condition"
          draggable="true"
          data-testid="flow-palette-condition"
          @dragstart="onDragStart($event, 'condition')"
          @click="addNode('condition')"
        >
          条件分支
        </button>
        <button
          type="button"
          class="palette-item palette-end"
          draggable="true"
          data-testid="flow-palette-end"
          @dragstart="onDragStart($event, 'end')"
          @click="addNode('end')"
        >
          结束
        </button>
        <div class="palette-title">连线</div>
        <button
          type="button"
          class="palette-item"
          :class="{ 'palette-active': edgeMode }"
          data-testid="flow-palette-edge"
          @click="toggleEdgeMode"
        >
          {{ edgeMode ? '连线中…' : '连线' }}
        </button>
        <button
          type="button"
          class="palette-item palette-return"
          :class="{ 'palette-active': returnEdgeMode }"
          data-testid="flow-palette-return-edge"
          @click="toggleReturnEdgeMode"
        >
          {{ returnEdgeMode ? '退回线中…' : '退回线' }}
        </button>
        <el-button
          size="small"
          plain
          type="danger"
          class="palette-delete"
          data-testid="flow-delete-selected-btn"
          @click="deleteSelected"
        >
          删除选中
        </el-button>
        <p v-if="hint" class="palette-hint" data-testid="flow-designer-hint">{{ hint }}</p>
      </aside>

      <div class="canvas-wrap" data-testid="flow-canvas-wrap" @dragover.prevent @drop="onDrop">
        <div ref="canvasRef" class="canvas" data-testid="flow-canvas"></div>
      </div>

      <aside class="config-panel" data-testid="flow-config-panel">
        <template v-if="selectedNode">
          <div class="config-title">{{ DEFAULT_NODE_NAME[selectedNode.type] }}节点</div>
          <div class="field-label">节点名称</div>
          <el-input
            v-model="nodeNameDraft"
            size="small"
            maxlength="64"
            placeholder="节点名称"
            data-testid="flow-node-name-input"
            @change="applyNodeName"
          />
          <template v-if="selectedNode.type === 'approval'">
            <div class="field-label">审批人类型</div>
            <el-select
              v-model="selectedNode.approverType"
              size="small"
              data-testid="flow-approver-type-select"
              @change="applyApproverConfig"
            >
              <el-option label="指定成员" value="user" />
              <el-option label="指定角色" value="role" />
              <el-option label="发起人部门负责人" value="deptLeader" />
              <el-option label="发起人自选" value="initiatorSelect" />
            </el-select>
            <template v-if="selectedNode.approverType === 'user'">
              <div class="field-label">指定成员</div>
              <el-select
                v-model="selectedNode.approverUserIds"
                size="small"
                multiple
                filterable
                placeholder="选择审批人"
                data-testid="flow-approver-select"
                @change="applyApproverConfig"
              >
                <el-option v-for="user in users" :key="user.id" :label="user.name" :value="user.id" />
              </el-select>
            </template>
            <template v-else-if="selectedNode.approverType === 'role'">
              <div class="field-label">指定角色（该角色下启用用户）</div>
              <el-select
                v-model="selectedNode.approverRoleIds"
                size="small"
                multiple
                filterable
                placeholder="选择角色"
                data-testid="flow-approver-role-select"
                @change="applyApproverConfig"
              >
                <el-option v-for="role in roles" :key="role.id" :label="role.name" :value="role.id" />
              </el-select>
            </template>
            <p v-else-if="selectedNode.approverType === 'deptLeader'" class="config-empty">
              审批人为发起人所属部门的负责人（发起人未归属部门或部门未设置负责人时提交会被阻断并提示）。
            </p>
            <p v-else class="config-empty">提交审批时由发起人选择审批人。</p>
            <div class="field-label">多人审批方式</div>
            <el-radio-group
              v-model="selectedNode.multiMode"
              size="small"
              class="multimode-group"
              data-testid="flow-multimode-radio"
              @change="applyApproverConfig"
            >
              <el-radio-button value="or" data-testid="flow-multimode-or">或签</el-radio-button>
              <el-radio-button value="and" data-testid="flow-multimode-and">会签</el-radio-button>
            </el-radio-group>
          </template>
          <template v-else-if="selectedNode.type === 'cc'">
            <div class="field-label">抄送人类型</div>
            <el-select
              v-model="selectedNode.recipientType"
              size="small"
              data-testid="flow-cc-type-select"
              @change="applyCcConfig"
            >
              <el-option label="指定成员" value="user" />
              <el-option label="指定角色" value="role" />
            </el-select>
            <template v-if="selectedNode.recipientType === 'user'">
              <div class="field-label">指定成员（抄送人）</div>
              <el-select
                v-model="selectedNode.recipientUserIds"
                size="small"
                multiple
                filterable
                placeholder="选择抄送人"
                data-testid="flow-cc-user-select"
                @change="applyCcConfig"
              >
                <el-option v-for="user in users" :key="user.id" :label="user.name" :value="user.id" />
              </el-select>
            </template>
            <template v-else>
              <div class="field-label">指定角色（该角色下启用用户）</div>
              <el-select
                v-model="selectedNode.recipientRoleIds"
                size="small"
                multiple
                filterable
                placeholder="选择角色"
                data-testid="flow-cc-role-select"
                @change="applyCcConfig"
              >
                <el-option v-for="role in roles" :key="role.id" :label="role.name" :value="role.id" />
              </el-select>
            </template>
            <p class="config-empty">流程到达抄送节点时为抄送人生成抄送记录并自动继续流转（不阻塞审批）。</p>
          </template>
          <p v-else-if="selectedNode.type === 'condition'" class="config-empty">
            条件分支节点：请选中其出线（连线）配置结构化条件与默认分支。
          </p>
          <el-button
            size="small"
            plain
            type="danger"
            class="config-delete"
            data-testid="flow-delete-node-btn"
            @click="deleteSelected"
          >
            删除节点
          </el-button>
        </template>
        <template v-else-if="selectedEdge">
          <div class="config-title">{{ selectedEdge.isReturn ? '退回线' : '连线' }}</div>
          <template v-if="selectedEdge.isReturn || selectedEdge.fromApproval">
            <div class="field-label">{{ selectedEdge.isReturn ? '退回按钮' : '审批按钮' }}</div>
            <el-select
              v-model="selectedEdge.buttonId"
              size="small"
              clearable
              filterable
              :placeholder="selectedEdge.isReturn ? '默认「驳回」按钮' : '默认「同意」按钮'"
              data-testid="flow-edge-button-select"
              @change="applyEdgeButton"
            >
              <el-option
                v-for="button in buttons"
                :key="button.id"
                :label="`${button.name}（${button.code}）`"
                :value="button.id"
              />
            </el-select>
            <div class="field-label">按钮名称（本地改名，留空使用目录名称）</div>
            <el-input
              v-model="selectedEdge.buttonLabel"
              size="small"
              maxlength="64"
              placeholder="按钮名称"
              data-testid="flow-edge-button-label"
              @change="applyEdgeButton"
            />
            <div class="field-label">按钮图标</div>
            <el-checkbox
              v-model="selectedEdge.buttonCustomIcon"
              size="small"
              data-testid="flow-edge-button-custom-icon"
              @change="applyEdgeButton"
            >
              自定义图标
            </el-checkbox>
            <ElementIconPicker
              v-if="selectedEdge.buttonCustomIcon"
              :model-value="selectedEdge.buttonIcon"
              testid-prefix="flow-edge-button"
              @update:model-value="onEdgeButtonIconChange"
            />
            <p v-else class="config-empty">默认使用按钮目录中的图标。</p>
            <div class="field-label">按钮显隐</div>
            <el-switch
              v-model="selectedEdge.buttonVisible"
              size="small"
              data-testid="flow-edge-button-visible"
              @change="applyEdgeButton"
            />
            <p
              v-if="selectedEdge.fromApproval && !selectedEdge.isReturn"
              class="config-empty"
              data-testid="flow-edge-button-tip"
            >
              审批节点有多条普通出线时，每条出线须绑定按钮目录中的按钮：待办将显示按钮组，点击哪个按钮就沿对应出线流转。
            </p>
          </template>
          <p v-if="selectedEdge.isReturn" class="config-empty" data-testid="flow-return-edge-tip">
            退回线：审批人驳回时点击对应退回按钮退回到其目标节点（只能指向更早的审批节点或开始节点）。
          </p>
          <template v-else-if="selectedEdge.fromCondition">
            <div class="field-label">分支类型</div>
            <el-radio-group
              v-model="selectedEdge.branchMode"
              size="small"
              class="multimode-group"
              data-testid="flow-edge-branch-mode"
              @change="applyEdgeCondition"
            >
              <el-radio-button value="condition" data-testid="flow-edge-branch-condition">条件</el-radio-button>
              <el-radio-button value="default" data-testid="flow-edge-branch-default">默认分支</el-radio-button>
            </el-radio-group>
            <template v-if="selectedEdge.branchMode === 'condition'">
              <div class="field-label">条件逻辑</div>
              <el-radio-group
                v-model="selectedEdge.logic"
                size="small"
                class="multimode-group"
                data-testid="flow-condition-logic"
                @change="applyEdgeCondition"
              >
                <el-radio-button value="and" data-testid="flow-condition-logic-and">AND</el-radio-button>
                <el-radio-button value="or" data-testid="flow-condition-logic-or">OR</el-radio-button>
              </el-radio-group>
              <p v-if="currentFields.length === 0" class="config-empty">请先选择绑定表单后再配置条件字段。</p>
              <div
                v-for="(rule, index) in selectedEdge.rules"
                :key="index"
                class="rule-block"
                data-testid="flow-rule-row"
              >
                <div class="field-label">字段</div>
                <el-select
                  v-model="rule.field"
                  size="small"
                  placeholder="选择字段"
                  data-testid="flow-rule-field"
                  @change="onRuleFieldChange(rule)"
                >
                  <el-option
                    v-for="field in currentFields"
                    :key="field.name"
                    :label="field.label"
                    :value="field.name"
                  />
                </el-select>
                <div class="field-label">运算符</div>
                <el-select
                  v-model="rule.operator"
                  size="small"
                  placeholder="运算符"
                  data-testid="flow-rule-operator"
                  @change="onRuleOperatorChange(rule)"
                >
                  <el-option
                    v-for="op in operatorOptionsOf(rule.field)"
                    :key="op"
                    :label="CONDITION_OPERATOR_LABELS[op]"
                    :value="op"
                  />
                </el-select>
                <template v-if="isValuelessConditionOperator(rule.operator)">
                  <span class="field-label" :data-testid="`flow-rule-novalue-${rule.field}`">无需填写比较值</span>
                </template>
                <template v-else-if="rule.operator === 'between'">
                  <div class="field-label">比较值（起）</div>
                  <el-input
                    v-model="rule.value"
                    size="small"
                    placeholder="起始值"
                    data-testid="flow-rule-value"
                    @change="applyEdgeCondition"
                  />
                  <div class="field-label">比较值（止）</div>
                  <el-input
                    v-model="rule.valueEnd"
                    size="small"
                    placeholder="结束值"
                    data-testid="flow-rule-value-end"
                    @change="applyEdgeCondition"
                  />
                </template>
                <template v-else>
                  <div class="field-label">比较值</div>
                  <el-select
                    v-if="isMultiValueConditionOperator(rule.operator)"
                    v-model="rule.value"
                    multiple
                    filterable
                    :allow-create="!isOptionValueField(fieldOf(rule.field), rule.operator)"
                    default-first-option
                    size="small"
                    placeholder="选择或输入后回车添加"
                    data-testid="flow-rule-value"
                    @change="applyEdgeCondition"
                  >
                    <el-option
                      v-for="option in fieldOf(rule.field)?.options ?? []"
                      :key="option.value"
                      :label="option.label"
                      :value="option.value"
                    />
                  </el-select>
                  <el-select
                    v-else-if="isOptionValueField(fieldOf(rule.field), rule.operator)"
                    v-model="rule.value"
                    size="small"
                    placeholder="选择值"
                    data-testid="flow-rule-value"
                    @change="applyEdgeCondition"
                  >
                    <el-option
                      v-for="option in fieldOf(rule.field)?.options ?? []"
                      :key="option.value"
                      :label="option.label"
                      :value="option.value"
                    />
                  </el-select>
                  <el-select
                    v-else-if="fieldOf(rule.field)?.type === 'switch'"
                    v-model="rule.value"
                    size="small"
                    placeholder="选择值"
                    data-testid="flow-rule-value"
                    @change="applyEdgeCondition"
                  >
                    <el-option label="是" :value="true" />
                    <el-option label="否" :value="false" />
                  </el-select>
                  <el-input
                    v-else
                    v-model="rule.value"
                    size="small"
                    placeholder="比较值"
                    data-testid="flow-rule-value"
                    @change="applyEdgeCondition"
                  />
                </template>
                <el-button size="small" link type="danger" data-testid="flow-rule-remove" @click="removeRule(index)">
                  删除规则
                </el-button>
              </div>
              <el-button size="small" plain data-testid="flow-rule-add" @click="addRule">添加规则</el-button>
            </template>
            <p v-else class="config-empty">
              默认分支：所有条件均未命中时走此连线（每个条件分支节点必须有且仅有一条默认分支）。
            </p>
          </template>
          <p v-else-if="!selectedEdge.fromApproval" class="config-empty">已在画布中选中一条连线，可删除后重新连接。</p>
          <el-button
            size="small"
            plain
            type="danger"
            class="config-delete"
            data-testid="flow-delete-edge-btn"
            @click="deleteSelected"
          >
            删除连线
          </el-button>
        </template>
        <template v-else>
          <div class="config-title">属性配置</div>
          <p class="config-empty">
            点击画布中的节点或连线进行配置；点击左侧调色板添加节点，使用「连线」依次点击起点与终点节点连接。
          </p>
        </template>
      </aside>
    </div>
  </div>
</template>

<style scoped>
.flow-designer {
  display: flex;
  flex-direction: column;
  gap: 8px;
  height: 100%;
  padding: 10px 12px 12px;
  box-sizing: border-box;
  user-select: none;
}

.designer-header {
  display: flex;
  align-items: center;
  gap: 8px;
}

.name-input {
  width: 180px;
}

.form-select {
  width: 160px;
}

.header-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-left: auto;
}

.designer-alert {
  flex-shrink: 0;
}

.designer-body {
  display: flex;
  flex: 1;
  gap: 8px;
  min-height: 0;
}

.palette {
  display: flex;
  flex-direction: column;
  gap: 6px;
  width: 96px;
  flex-shrink: 0;
  padding: 8px;
  border-radius: var(--lc-radius-lg);
  background: var(--lc-surface);
  border: 1px solid var(--lc-border);
  box-sizing: border-box;
  overflow: auto;
}

.palette-title {
  font-size: 11px;
  font-weight: 600;
  color: var(--lc-text-muted);
  margin-top: 4px;
}

.palette-item {
  width: 100%;
  padding: 7px 4px;
  border-radius: var(--lc-radius);
  border: 1px solid var(--lc-border-strong);
  background: var(--lc-surface-raised);
  color: var(--lc-text);
  font-size: 12px;
  cursor: grab;
  text-align: center;
  transition:
    border-color 0.14s ease,
    background 0.14s ease,
    color 0.14s ease;
}

.palette-start {
  border-color: var(--lc-flow-start-stroke);
  background: var(--lc-flow-start-fill);
  color: var(--lc-flow-start-text);
}

.palette-approval {
  border-color: var(--lc-flow-approval-stroke);
  background: var(--lc-flow-approval-fill);
  color: var(--lc-flow-approval-text);
}

.palette-cc {
  border-color: var(--lc-flow-cc-stroke);
  background: var(--lc-flow-cc-fill);
  color: var(--lc-flow-cc-text);
}

.palette-condition {
  border-color: var(--lc-flow-condition-stroke);
  background: var(--lc-flow-condition-fill);
  color: var(--lc-flow-condition-text);
}

.palette-end {
  border-color: var(--lc-flow-end-stroke);
  background: var(--lc-flow-end-fill);
  color: var(--lc-flow-end-text);
}

.palette-return {
  border-style: dashed;
  border-color: var(--lc-flow-end-stroke);
  background: var(--lc-flow-end-fill);
  color: var(--lc-flow-end-text);
}

.palette-item:hover {
  border-color: var(--lc-signal);
}

.palette-item.palette-active {
  border-color: var(--lc-signal);
  background: var(--lc-signal-soft);
  color: var(--lc-signal);
  font-weight: 600;
}

.palette-delete {
  margin-top: 8px;
  width: 100%;
}

.palette-hint {
  margin: 6px 0 0;
  font-size: 11px;
  line-height: 1.5;
  color: var(--lc-warning);
}

.canvas-wrap {
  position: relative;
  flex: 1;
  min-width: 0;
  min-height: 260px;
  border-radius: var(--lc-radius-lg);
  border: 1px solid var(--lc-border);
  background: var(--lc-surface-sunken);
  overflow: hidden;
}

.canvas {
  position: absolute;
  inset: 0;
}

.config-panel {
  display: flex;
  flex-direction: column;
  gap: 6px;
  width: 210px;
  flex-shrink: 0;
  padding: 8px 10px;
  border-radius: var(--lc-radius-lg);
  background: var(--lc-surface);
  border: 1px solid var(--lc-border);
  box-sizing: border-box;
  overflow: auto;
}

.config-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--lc-text);
}

.field-label {
  margin-top: 4px;
  font-size: 11px;
  color: var(--lc-text-muted);
}

.config-empty {
  margin: 0;
  font-size: 12px;
  line-height: 1.6;
  color: var(--lc-text-muted);
}

.multimode-group {
  display: flex;
  flex-wrap: wrap;
}

.rule-block {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 6px;
  border-radius: var(--lc-radius);
  border: 1px dashed var(--lc-border-strong);
  background: var(--lc-surface-sunken);
  margin-top: 4px;
}

.config-delete {
  margin-top: 8px;
}
</style>
