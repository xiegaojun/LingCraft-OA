<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import { ElMessage } from 'element-plus';
import LogicFlow, {
  CircleNode,
  CircleNodeModel,
  PolylineEdge,
  PolylineEdgeModel,
  RectNode,
  RectNodeModel,
  h,
} from '@logicflow/core';
import '@logicflow/core/es/style/index.css';
import ElementIconPicker from '@/components/ElementIconPicker.vue';
import DeptPickerTrigger from '@/components/pickers/DeptPickerTrigger.vue';
import UserPickerTrigger from '@/components/pickers/UserPickerTrigger.vue';
import RolePickerTrigger from '@/components/pickers/RolePickerTrigger.vue';
import { createFlow, fetchFlowDesignerOptions, updateFlow } from '@/api/flows';
import { ApiError } from '@/api/http';
import { useSettingsStore } from '@/stores/settings';
import { cssToken } from '@/utils/theme-tokens';
import type {
  ApproverConfig,
  BasicDeptTreeNode,
  CcConfig,
  FlowAnchorDirection,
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
  MultiMode,
} from '@/types/api';

/**
 * 流程设计器（ADR-0013 流程 DSL v3）：基于 LogicFlow 画布（ADR-0004）。
 * - 左侧调色板仅提供「开始 / 审批 / 结束」三类节点（开始节点四向锚点、出线仍限 1 条，结束节点仅左锚点），从节点锚点拖拽连线；
 *   选中节点或连线后可按「删除选中」按钮或键盘 Delete / Backspace 删除（输入框编辑、设计器隐藏或未交互时不触发）；
 *   连线统一为普通单向箭头，取消退回线与边类型；全部连线可在右侧面板配置画布颜色（#RRGGBB，仅画布生效）；
 *   画布支持鼠标滚轮缩放（0.5–2.0）；
 * - 审批节点每条出线即一个审批按钮：画布线上显示按钮名称；选中/点击连线在右侧面板编辑
 *   按钮名称（必填、节点内唯一）、按钮图标（可选）、审批备注开关（默认关）与抄送（成员/角色/组织，可空）；
 * - 审批节点属性：节点名称、审批人类型（指定成员 / 指定角色 / 指定组织 / 发起人部门负责人 / 发起人自选）、多人审批方式（或签 / 会签）；
 * - 保存前做本地校验（按钮重名、缺失出线、不可达结束、自环等）并在设计器顶部提示；
 *   通过后提交流程名称、绑定表单与 v3 JSON DSL；
 * - 旧流程定义（非 v3 DSL）打开时提示需按新模型重新设计，画布不载入旧定义。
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
  end: 'flow-end',
};

const DEFAULT_NODE_NAME: Record<FlowNodeType, string> = {
  start: '开始',
  approval: '审批',
  end: '结束',
};

const DRAG_MIME = 'application/x-lingcraft-flow-node';
const MAX_NAME_LENGTH = 64;

/** 开始/审批节点四向锚点对应的 LogicFlow 锚点 id 后缀（四向：_0 上 / _1 右 / _2 下 / _3 左） */
const FOUR_WAY_ANCHOR_SUFFIX: Record<FlowAnchorDirection, string> = {
  top: '0',
  right: '1',
  bottom: '2',
  left: '3',
};

/** 方向 → LogicFlow 锚点 id（开始/审批节点四向锚点，结束节点仅左锚点 `_in`；无对应锚点返回 null） */
function directionToAnchorId(nodeId: string, nodeType: FlowNodeType, direction: FlowAnchorDirection): string | null {
  if (nodeType === 'end') {
    return direction === 'left' ? `${nodeId}_in` : null;
  }
  return `${nodeId}_${FOUR_WAY_ANCHOR_SUFFIX[direction]}`;
}

/** LogicFlow 锚点 id → 方向（与 directionToAnchorId 互逆；无法识别返回 null，由 LogicFlow 就近锚点回退） */
function anchorIdToDirection(
  nodeId: string,
  nodeType: FlowNodeType,
  anchorId: string | null | undefined,
): FlowAnchorDirection | null {
  if (!anchorId) return null;
  if (nodeType === 'end') {
    return anchorId === `${nodeId}_in` ? 'left' : null;
  }
  const prefix = `${nodeId}_`;
  if (!anchorId.startsWith(prefix)) return null;
  const suffix = anchorId.slice(prefix.length);
  const matched = (Object.entries(FOUR_WAY_ANCHOR_SUFFIX) as Array<[FlowAnchorDirection, string]>).find(
    ([, value]) => value === suffix,
  );
  return matched ? matched[0] : null;
}

/**
 * 旧定义中未带锚点字段的边基线（按边 id）：加载时由 LogicFlow 就近回退解析锚点；
 * 保存时若该侧锚点未变化则不写方向字段（旧定义保持缺省、不强制迁移）。
 */
interface LegacyAnchorBaseline {
  sourceLegacy: boolean;
  targetLegacy: boolean;
  sourceAnchorId: string | null;
  targetAnchorId: string | null;
}
const legacyAnchorBaselines = new Map<string, LegacyAnchorBaseline>();

/** 连线画布颜色快速色板（取自主题令牌，仅设计器画布生效，不参与运行时审批按钮配色） */
const EDGE_COLOR_TOKENS = [
  '--lc-flow-edge-preset-1',
  '--lc-flow-edge-preset-2',
  '--lc-flow-edge-preset-3',
  '--lc-flow-edge-preset-4',
  '--lc-flow-edge-preset-5',
  '--lc-flow-edge-preset-6',
] as const;
const edgeColorPresets = computed(() =>
  EDGE_COLOR_TOKENS.map((token) => cssToken(token).toUpperCase()).filter((color) => /^#[0-9A-F]{6}$/.test(color)),
);

/** 规范化连线颜色：仅接受 #RRGGBB 并统一大写；空值表示沿用主题默认色 */
function normalizeEdgeColor(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const color = raw.trim().toUpperCase();
  return /^#[0-9A-F]{6}$/.test(color) ? color : null;
}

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

interface GraphEdgeLike {
  id: string;
  sourceNodeId: string;
  targetNodeId: string;
}

interface GraphLike {
  edges: GraphEdgeLike[];
}

/** 是否已存在相同起止的连线（exceptEdgeId 用于调整已有连线时排除自身） */
function isDuplicateEdge(graph: GraphLike, sourceId: string, targetId: string, exceptEdgeId?: string): boolean {
  return graph.edges.some(
    (edge) => edge.sourceNodeId === sourceId && edge.targetNodeId === targetId && edge.id !== exceptEdgeId,
  );
}

/**
 * 开始节点样式（圆形、哑光控制台：深绿底 + 翠绿描边）。
 * 画布节点/连线配色为 LogicFlow JS 调色板：在样式计算时读取 --lc-flow-* 语义令牌（随深/浅主题切换重绘）。
 * 开始节点四向锚点（上/右/下/左）：出线最多 1 条（四向任选）；入线四向均可、允许多条（指向开始节点=退回发起人）。
 */
class FlowStartModel extends CircleNodeModel {
  setAttributes(): void {
    this.r = 26;
  }
  getDefaultAnchor() {
    const anchorId = (direction: FlowAnchorDirection) => directionToAnchorId(this.id, 'start', direction)!;
    return [
      { x: this.x, y: this.y - this.r, id: anchorId('top') },
      { x: this.x + this.r, y: this.y, id: anchorId('right') },
      { x: this.x, y: this.y + this.r, id: anchorId('bottom') },
      { x: this.x - this.r, y: this.y, id: anchorId('left') },
    ];
  }
  getConnectedSourceRules() {
    const graph = this.graphModel as unknown as GraphLike;
    this.sourceRules = [
      {
        message: '连线不能连接节点自身',
        validate: (source, target) => !source || !target || source.id !== target.id,
      },
      {
        message: '已存在相同连线',
        validate: (source, target, _sourceAnchor, _targetAnchor, edgeId) =>
          !source || !target || !isDuplicateEdge(graph, source.id, target.id, edgeId),
      },
      {
        message: '开始节点只能有一条出线',
        validate: (source, _target, _sourceAnchor, _targetAnchor, edgeId) =>
          !source || graph.edges.every((edge) => edge.sourceNodeId !== source.id || edge.id === edgeId),
      },
    ];
    return this.sourceRules;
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

/** 审批节点样式（圆角矩形、琥珀描边）：每条出线绑定一个审批按钮 */
class FlowApprovalModel extends RectNodeModel {
  setAttributes(): void {
    this.width = 120;
    this.height = 46;
    this.radius = 8;
  }
  getConnectedSourceRules() {
    const graph = this.graphModel as unknown as GraphLike;
    this.sourceRules = [
      {
        message: '连线不能连接节点自身',
        validate: (source, target) => !source || !target || source.id !== target.id,
      },
      {
        message: '已存在相同连线',
        validate: (source, target, _sourceAnchor, _targetAnchor, edgeId) =>
          !source || !target || !isDuplicateEdge(graph, source.id, target.id, edgeId),
      },
    ];
    return this.sourceRules;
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

/** 结束节点样式（圆形、红色描边）：仅 1 个连入点（左锚点，允许多条连线汇入），不能有出线 */
class FlowEndModel extends CircleNodeModel {
  setAttributes(): void {
    this.r = 26;
  }
  getDefaultAnchor() {
    return [{ x: this.x - this.r, y: this.y, id: `${this.id}_in` }];
  }
  getConnectedSourceRules() {
    this.sourceRules = [{ message: '结束节点不能有出线', validate: () => false }];
    return this.sourceRules;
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

/**
 * 流程连线（单向箭头，ADR-0013）：基于 polyline 去掉 LogicFlow 默认起点箭头，仅保留终点实心箭头。
 * - 模型：箭头样式强制 startArrowType = 'none'，终点保持 solid；
 * - 视图：描边路径不输出 marker-start 属性，仅引用终点 marker（起点不绘制箭头）。
 */
class FlowEdgeModel extends PolylineEdgeModel {
  getEdgeStyle() {
    const style = super.getEdgeStyle();
    const props = (this.properties ?? {}) as { color?: unknown };
    const color = normalizeEdgeColor(props.color);
    return color ? { ...style, stroke: color } : style;
  }
  getArrowStyle() {
    const style = super.getArrowStyle();
    return { ...style, startArrowType: 'none' as const, endArrowType: 'solid' as const };
  }
}
class FlowEdgeView extends PolylineEdge {
  getStartArrow() {
    return null;
  }
  getEdge() {
    const model = this.props.model;
    const style = model.getEdgeStyle();
    return h('polyline', {
      points: model.points,
      ...style,
      fill: 'none',
      markerEnd: model.arrowConfig?.markerEnd,
    });
  }
}

interface SelectedNodeState {
  id: string;
  type: FlowNodeType;
  name: string;
  approverType: ApproverType;
  approverUserIds: number[];
  approverRoleIds: number[];
  approverDeptIds: number[];
  /** 发起人自选绑定的表单字段名（空串表示未绑定，提交时手动选择审批人） */
  initiatorField: string;
  multiMode: MultiMode;
}

interface SelectedEdgeState {
  id: string;
  sourceNodeId: string;
  targetNodeId: string;
  /** 出线起点是否为审批节点（审批出线即审批按钮：按钮名称必填、节点内唯一） */
  fromApproval: boolean;
  /** 审批按钮名称草稿（必填）与图标（可选 Element 图标名，空串表示无图标） */
  buttonName: string;
  buttonIcon: string;
  /** 该审批出线按钮是否启用审批备注（默认关） */
  commentEnabled: boolean;
  /** 连线画布颜色（空串表示沿用主题默认色） */
  color: string;
  /** 连线抄送草稿（可空）：指定成员 / 指定角色 / 指定组织与选中项 */
  ccType: 'user' | 'role' | 'dept';
  ccUserIds: number[];
  ccRoleIds: number[];
  ccDeptIds: number[];
}

const name = ref(props.flow?.name ?? '');
const formId = ref<number | null>(props.flow?.formId ?? props.contextForm?.formId ?? null);
const forms = ref<FlowFormOption[]>([]);
const roles = ref<FlowRoleOption[]>([]);
const depts = ref<BasicDeptTreeNode[]>([]);
/** 当前绑定表单（表单上下文优先，否则取顶部表单下拉） */
const boundFormId = computed<number | null>(() => (props.contextForm ? props.contextForm.formId : formId.value));
const boundFormFields = computed<FormField[]>(() => {
  const id = boundFormId.value;
  if (id === null) return [];
  return forms.value.find((form) => Number(form.id) === Number(id))?.fields ?? [];
});
/** 发起人自选可绑定的表单字段：仅用户弹窗选择器（userPicker，单选/多选） */
const initiatorFieldOptions = computed<FormField[]>(() =>
  boundFormFields.value.filter((field) => field.type === 'userPicker'),
);
const saving = ref(false);
const errorMessage = ref('');
const hint = ref('');
const canvasRef = ref<HTMLDivElement | null>(null);
const rootRef = ref<HTMLDivElement | null>(null);
const lfRef = shallowRef<LogicFlow | null>(null);

const selectedNode = ref<SelectedNodeState | null>(null);
const selectedEdge = ref<SelectedEdgeState | null>(null);
const nodeNameDraft = ref('');
/** 指针最近是否在流程设计器内按下（用于避免切到其他窗口后键盘误删后台画布） */
const pointerInsideDesigner = ref(false);

let resizeObserver: ResizeObserver | null = null;

/** 旧流程定义重设计提示（非旧定义为空串） */
const legacyMessage = computed(() => {
  const flow = props.flow;
  if (!flow || !flow.legacy) return '';
  return (
    flow.legacyMessage ||
    '流程定义已升级：不再支持抄送节点、条件分支节点与退回线，请按新模型重新设计流程（节点仅保留开始/审批/结束，连线即审批按钮）'
  );
});

function lfTypeToNodeType(type: string): FlowNodeType {
  if (type === 'flow-start') return 'start';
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
  approverDeptIds: number[];
  initiatorField: string;
  multiMode: MultiMode;
} {
  const config =
    rawApprover && typeof rawApprover === 'object'
      ? (rawApprover as {
          type?: unknown;
          userIds?: unknown;
          roleIds?: unknown;
          deptIds?: unknown;
          initiatorField?: unknown;
        })
      : null;
  const type = config?.type;
  // 兼容旧版定义别名 users → user；multiMode 旧别名 any → or、all → and（缺省 or 或签）
  const normalizedType = type === 'users' ? 'user' : type;
  const approverType: ApproverType =
    normalizedType === 'user' ||
    normalizedType === 'role' ||
    normalizedType === 'dept' ||
    normalizedType === 'deptLeader' ||
    normalizedType === 'initiatorSelect'
      ? normalizedType
      : 'user';
  return {
    approverType,
    approverUserIds: toPositiveIds(config?.userIds),
    approverRoleIds: toPositiveIds(config?.roleIds),
    approverDeptIds: toPositiveIds(config?.deptIds),
    initiatorField: typeof config?.initiatorField === 'string' ? config.initiatorField.trim() : '',
    multiMode: rawMultiMode === 'and' || rawMultiMode === 'all' ? 'and' : 'or',
  };
}

function buildApproverPayload(node: {
  approverType: ApproverType;
  approverUserIds: number[];
  approverRoleIds: number[];
  approverDeptIds: number[];
  initiatorField?: string;
}): ApproverConfig {
  if (node.approverType === 'user') {
    return { type: 'user', userIds: dedupeIds(node.approverUserIds) };
  }
  if (node.approverType === 'role') {
    return { type: 'role', roleIds: dedupeIds(node.approverRoleIds) };
  }
  if (node.approverType === 'dept') {
    return { type: 'dept', deptIds: dedupeIds(node.approverDeptIds) };
  }
  if (node.approverType === 'initiatorSelect') {
    const field = typeof node.initiatorField === 'string' ? node.initiatorField.trim() : '';
    return field ? { type: 'initiatorSelect', initiatorField: field } : { type: 'initiatorSelect' };
  }
  return { type: node.approverType };
}

/** 读取连线抄送配置（指定成员 / 指定角色 / 指定组织；可空） */
function readCcState(raw: unknown): {
  ccType: 'user' | 'role' | 'dept';
  ccUserIds: number[];
  ccRoleIds: number[];
  ccDeptIds: number[];
} {
  const config =
    raw && typeof raw === 'object'
      ? (raw as { type?: unknown; userIds?: unknown; roleIds?: unknown; deptIds?: unknown })
      : null;
  const ccType: 'user' | 'role' | 'dept' = config?.type === 'role' ? 'role' : config?.type === 'dept' ? 'dept' : 'user';
  return {
    ccType,
    ccUserIds: toPositiveIds(config?.userIds),
    ccRoleIds: toPositiveIds(config?.roleIds),
    ccDeptIds: toPositiveIds(config?.deptIds),
  };
}

/** 由抄送草稿构造提交给后端的连线抄送配置（未选任何成员/角色/部门返回 null，表示不抄送） */
function buildCcPayload(edge: SelectedEdgeState): CcConfig | null {
  if (edge.ccType === 'role') {
    const roleIds = dedupeIds(edge.ccRoleIds);
    return roleIds.length > 0 ? { type: 'role', roleIds } : null;
  }
  if (edge.ccType === 'dept') {
    const deptIds = dedupeIds(edge.ccDeptIds);
    return deptIds.length > 0 ? { type: 'dept', deptIds } : null;
  }
  const userIds = dedupeIds(edge.ccUserIds);
  return userIds.length > 0 ? { type: 'user', userIds } : null;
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
    type === 'approval' ? { approver: { type: 'user', userIds: [] as number[] }, multiMode: 'or' } : {};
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
  const props = (model.properties ?? {}) as { approver?: unknown; multiMode?: unknown };
  const approverState = readApproverState(props.approver, props.multiMode);
  selectedNode.value = {
    id,
    type,
    name: readNodeText(model.text),
    ...approverState,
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
  const fromApproval = source ? lfTypeToNodeType(source.type) === 'approval' : false;
  const props = (model.properties ?? {}) as {
    button?: FlowEdgeButton | null;
    cc?: CcConfig | null;
    color?: unknown;
  };
  const button = props.button ?? null;
  const ccState = readCcState(props.cc);
  selectedEdge.value = {
    id,
    sourceNodeId: model.sourceNodeId,
    targetNodeId: model.targetNodeId,
    fromApproval,
    buttonName: button?.name ?? readNodeText(model.text),
    buttonIcon: button?.icon ?? '',
    commentEnabled: button?.commentEnabled === true,
    color: normalizeEdgeColor(props.color) ?? '',
    ...ccState,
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

/** 应用审批节点配置（审批人类型、多人审批方式）到画布节点属性 */
function applyApproverConfig(): void {
  const lf = lfRef.value;
  const current = selectedNode.value;
  if (!lf || !current || current.type !== 'approval') return;
  current.approverUserIds = dedupeIds(current.approverUserIds);
  current.approverRoleIds = dedupeIds(current.approverRoleIds);
  current.approverDeptIds = dedupeIds(current.approverDeptIds);
  current.initiatorField = typeof current.initiatorField === 'string' ? current.initiatorField.trim() : '';
  lf.setProperties(current.id, {
    approver: buildApproverPayload(current),
    multiMode: current.multiMode === 'and' ? 'and' : 'or',
  });
}

/** 应用审批按钮配置（名称必填、图标可选、审批备注开关）到画布连线属性与线上按钮名称 */
function applyEdgeButton(): void {
  const lf = lfRef.value;
  const edge = selectedEdge.value;
  if (!lf || !edge || !edge.fromApproval) return;
  const buttonName = edge.buttonName.trim();
  const icon = edge.buttonIcon.trim();
  lf.setProperties(edge.id, {
    button: { name: buttonName, icon: icon === '' ? null : icon, commentEnabled: edge.commentEnabled === true },
  });
  lf.updateText(edge.id, buttonName);
}

/** 应用连线画布颜色（空串表示恢复主题默认色） */
function applyEdgeColor(): void {
  const lf = lfRef.value;
  const edge = selectedEdge.value;
  if (!lf || !edge) return;
  edge.color = normalizeEdgeColor(edge.color) ?? '';
  lf.setProperties(edge.id, { color: edge.color || null });
}

function applyEdgeColorPreset(color: string): void {
  if (!selectedEdge.value) return;
  selectedEdge.value.color = color;
  applyEdgeColor();
}

function clearEdgeColor(): void {
  if (!selectedEdge.value) return;
  selectedEdge.value.color = '';
  applyEdgeColor();
}

function onEdgeButtonIconChange(icon: string): void {
  if (!selectedEdge.value) return;
  selectedEdge.value.buttonIcon = icon;
  applyEdgeButton();
}

function clearEdgeButtonIcon(): void {
  if (!selectedEdge.value) return;
  selectedEdge.value.buttonIcon = '';
  applyEdgeButton();
}

/** 应用连线抄送配置（可空）到画布连线属性 */
function applyEdgeCc(): void {
  const lf = lfRef.value;
  const edge = selectedEdge.value;
  if (!lf || !edge) return;
  lf.setProperties(edge.id, { cc: buildCcPayload(edge) });
}

function deleteSelected(): void {
  const lf = lfRef.value;
  if (!lf || saving.value) return;
  if (selectedNode.value) {
    lf.deleteNode(selectedNode.value.id);
    clearSelection();
    hint.value = '';
  } else if (selectedEdge.value) {
    lf.deleteEdge(selectedEdge.value.id);
    clearSelection();
    hint.value = '';
  }
}

/** 本设计器所属 .app-window 是否为当前桌面 z-index 最顶层的可见窗口（非桌面窗口容器时退回现有守卫） */
function isTopMostVisibleAppWindow(winEl: Element | null): boolean {
  if (!(winEl instanceof HTMLElement)) return true;
  const visibleWindows = Array.from(document.querySelectorAll('.app-window')).filter((el) => {
    if (!(el instanceof HTMLElement)) return false;
    const style = window.getComputedStyle(el);
    return el.getClientRects().length > 0 && style.display !== 'none' && style.visibility !== 'hidden';
  });
  const ownZ = Number.parseFloat(window.getComputedStyle(winEl).zIndex);
  const zValues = visibleWindows
    .map((el) => Number.parseFloat(window.getComputedStyle(el).zIndex))
    .filter((z) => Number.isFinite(z));
  if (!Number.isFinite(ownZ) || zValues.length === 0) return true;
  return ownZ >= Math.max(...zValues) - 1;
}

/** 键盘删除守卫：非组合键、指针在设计器内按下、设计器窗口可见且位于最顶层、焦点不在可编辑元素内 */
function onDocumentKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Delete' && event.key !== 'Backspace') return;
  if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return;
  if (!pointerInsideDesigner.value || saving.value) return;
  if (!selectedNode.value && !selectedEdge.value) return;

  const root = rootRef.value;
  if (!root || !root.isConnected || root.getClientRects().length === 0) return;
  const winEl = root.closest('.app-window');
  if (winEl instanceof HTMLElement) {
    const style = window.getComputedStyle(winEl);
    if (style.display === 'none' || style.visibility === 'hidden' || winEl.getClientRects().length === 0) return;
  }
  if (!isTopMostVisibleAppWindow(winEl)) return;

  const target = event.target;
  if (
    target instanceof HTMLElement &&
    (target.isContentEditable ||
      target.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""], .CodeMirror'))
  ) {
    return;
  }

  event.preventDefault();
  deleteSelected();
}

function onDocumentPointerDown(event: PointerEvent): void {
  const root = rootRef.value;
  pointerInsideDesigner.value = Boolean(root && event.target instanceof Node && root.contains(event.target));
}

const draggingNodeType = ref<FlowNodeType | null>(null);

function onDragStart(event: DragEvent, type: FlowNodeType): void {
  if (!event.dataTransfer) return;
  draggingNodeType.value = type;
  event.dataTransfer.setData(DRAG_MIME, type);
  event.dataTransfer.effectAllowed = 'move';
}

function onDragEnd(): void {
  draggingNodeType.value = null;
}

function onDragOver(event: DragEvent): void {
  if (!draggingNodeType.value && !event.dataTransfer?.types.includes(DRAG_MIME)) return;
  event.preventDefault();
  if (event.dataTransfer?.types.includes(DRAG_MIME)) {
    event.dataTransfer.dropEffect = 'move';
  }
}

function onDrop(event: DragEvent): void {
  const rawType = event.dataTransfer?.getData(DRAG_MIME);
  if (rawType !== 'start' && rawType !== 'approval' && rawType !== 'end') return;
  event.preventDefault();
  draggingNodeType.value = null;
  const lf = lfRef.value;
  if (!lf) return;
  const point = lf.getPointByClient({ x: event.clientX, y: event.clientY }).canvasOverlayPosition;
  addNode(rawType, { x: Math.round(point.x), y: Math.round(point.y) });
}

/** 把 v3 流程定义（或空）转为 LogicFlow 初始图数据；坐标缺失（0,0）时按顺序自动排开 */
function definitionToGraphData(definition: FlowDefinition | null | undefined) {
  legacyAnchorBaselines.clear();
  const autoPosition = (index: number) => ({ x: 80 + index * 140, y: 150 });
  const legacyCommentByNodeId = new Map<string, boolean>();
  for (const node of definition?.nodes ?? []) {
    if (node.type === 'approval' && node.commentEnabled === true) {
      legacyCommentByNodeId.set(node.id, true);
    }
  }
  const nodes = (definition?.nodes ?? [])
    .filter((node) => node.type === 'start' || node.type === 'approval' || node.type === 'end')
    .map((node, index) => {
      const fallback = autoPosition(index);
      const useAuto = !node.x && !node.y;
      const properties =
        node.type === 'approval'
          ? {
              approver: node.approver ?? { type: 'user', userIds: [] },
              multiMode: node.multiMode ?? 'or',
            }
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
  const nodeTypeById = new Map(nodes.map((node) => [node.id, lfTypeToNodeType(node.type)]));
  const edges = (definition?.edges ?? []).map((edge) => {
    const button = edge.button
      ? {
          name: edge.button.name,
          icon: edge.button.icon ?? null,
          // 旧节点级审批备注开关自动迁移到该节点所有审批出线
          commentEnabled: edge.button.commentEnabled === true || legacyCommentByNodeId.get(edge.sourceNodeId) === true,
        }
      : undefined;
    const color = normalizeEdgeColor(edge.color);
    const sourceNodeType = nodeTypeById.get(edge.sourceNodeId);
    const targetNodeType = nodeTypeById.get(edge.targetNodeId);
    const sourceAnchorId =
      sourceNodeType && edge.sourceAnchor
        ? directionToAnchorId(edge.sourceNodeId, sourceNodeType, edge.sourceAnchor)
        : null;
    const targetAnchorId =
      targetNodeType && edge.targetAnchor
        ? directionToAnchorId(edge.targetNodeId, targetNodeType, edge.targetAnchor)
        : null;
    const sourceLegacy = edge.sourceAnchor === undefined || edge.sourceAnchor === null;
    const targetLegacy = edge.targetAnchor === undefined || edge.targetAnchor === null;
    if (sourceLegacy || targetLegacy) {
      legacyAnchorBaselines.set(edge.id, {
        sourceLegacy,
        targetLegacy,
        sourceAnchorId: null,
        targetAnchorId: null,
      });
    }
    return {
      id: edge.id,
      type: 'flow-edge',
      sourceNodeId: edge.sourceNodeId,
      targetNodeId: edge.targetNodeId,
      ...(sourceAnchorId ? { sourceAnchorId } : {}),
      ...(targetAnchorId ? { targetAnchorId } : {}),
      text: edge.button?.name ?? '',
      properties: {
        ...(button ? { button } : {}),
        ...(edge.cc ? { cc: edge.cc } : {}),
        ...(color ? { color } : {}),
      },
    };
  });
  return { nodes, edges };
}

/** 从画布读取当前 v3 流程定义（规范化白名单字段；审批出线必带按钮配置；连线可带抄送） */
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
      node.approver = buildApproverPayload(state);
      node.multiMode = state.multiMode;
    }
    return node;
  });
  const nodeTypeById = new Map(nodes.map((node) => [node.id, node.type]));
  const edges: FlowEdge[] = lf.graphModel.edges.map((model) => {
    const props = (model.properties ?? {}) as {
      button?: FlowEdgeButton | null;
      cc?: CcConfig | null;
      color?: unknown;
    };
    const edge: FlowEdge = {
      id: model.id,
      sourceNodeId: model.sourceNodeId,
      targetNodeId: model.targetNodeId,
    };
    const baseline = legacyAnchorBaselines.get(model.id);
    const sourceNodeType = nodeTypeById.get(model.sourceNodeId);
    const sourceAnchorId = model.sourceAnchorId ?? null;
    if (sourceNodeType && sourceAnchorId) {
      const unchangedLegacy = baseline?.sourceLegacy === true && baseline.sourceAnchorId === sourceAnchorId;
      const direction = anchorIdToDirection(model.sourceNodeId, sourceNodeType, sourceAnchorId);
      if (!unchangedLegacy && direction) {
        edge.sourceAnchor = direction;
      }
    }
    const targetNodeType = nodeTypeById.get(model.targetNodeId);
    const targetAnchorId = model.targetAnchorId ?? null;
    if (targetNodeType && targetAnchorId) {
      const unchangedLegacy = baseline?.targetLegacy === true && baseline.targetAnchorId === targetAnchorId;
      const direction = anchorIdToDirection(model.targetNodeId, targetNodeType, targetAnchorId);
      if (!unchangedLegacy && direction) {
        edge.targetAnchor = direction;
      }
    }
    if (nodeTypeById.get(model.sourceNodeId) === 'approval') {
      const rawName = typeof props.button?.name === 'string' ? props.button.name.trim() : '';
      const buttonName = rawName || readNodeText(model.text).trim();
      const rawIcon = typeof props.button?.icon === 'string' ? props.button.icon.trim() : '';
      edge.button = {
        name: buttonName,
        icon: rawIcon === '' ? null : rawIcon,
        commentEnabled: props.button?.commentEnabled === true,
      };
    }
    const color = normalizeEdgeColor(props.color);
    if (color) {
      edge.color = color;
    }
    if (props.cc) {
      edge.cc = props.cc;
    }
    return edge;
  });
  return { version: 3, nodes, edges };
}

/**
 * 设计器保存前本地校验（与后端 v3 规则一致，命中即提示）：
 * 开始/结束各 1 个、至少 1 个审批节点；开始节点有且仅有一条出线；结束节点无出线且至少一条入线；
 * 每个审批节点至少一条出线、每条出线必须配置审批按钮名称且节点内唯一；禁止自环/重复连线；
 * 全部节点从开始节点可达且每个节点都能到达结束节点（允许成环）。
 */
function validateFlow(
  definition: FlowDefinition,
  flowName: string,
  targetFormId: number | null,
  fields: FormField[],
): string | null {
  if (!flowName) return '请输入流程名称';
  if (targetFormId === null) return '请选择绑定表单';
  const { nodes, edges } = definition;
  const starts = nodes.filter((node) => node.type === 'start');
  if (starts.length !== 1) return `流程必须有且仅有一个开始节点（当前 ${starts.length} 个）`;
  const ends = nodes.filter((node) => node.type === 'end');
  if (ends.length !== 1) return `流程必须有且仅有一个结束节点（当前 ${ends.length} 个）`;
  const approvals = nodes.filter((node) => node.type === 'approval');
  if (approvals.length === 0) return '流程至少需要一个审批节点';
  const start = starts[0];
  const end = ends[0];
  const nodeById = new Map(nodes.map((node) => [node.id, node]));
  const seenPairs = new Set<string>();
  for (const edge of edges) {
    if (!nodeById.has(edge.sourceNodeId) || !nodeById.has(edge.targetNodeId)) {
      return `连线「${edge.id}」的起止节点不存在`;
    }
    if (edge.sourceNodeId === edge.targetNodeId) return `连线不能连接节点自身：${edge.sourceNodeId}`;
    const pair = `${edge.sourceNodeId} → ${edge.targetNodeId}`;
    if (seenPairs.has(pair)) return `存在重复连线：${pair}`;
    seenPairs.add(pair);
  }
  const outgoing = (nodeId: string) => edges.filter((edge) => edge.sourceNodeId === nodeId);
  const incoming = (nodeId: string) => edges.filter((edge) => edge.targetNodeId === nodeId);
  if (outgoing(start.id).length !== 1) return '开始节点必须有且仅有一条出线';
  if (outgoing(end.id).length > 0) return '结束节点不能有出线';
  for (const node of approvals) {
    const approver = node.approver;
    if (node.type === 'approval' && approver?.type === 'initiatorSelect' && approver.initiatorField) {
      const fieldName = approver.initiatorField;
      const field = fields.find((item) => item.name === fieldName);
      if (!field) return `审批节点「${node.name}」绑定的表单字段不存在：${fieldName}`;
      if (field.type !== 'userPicker') {
        return `审批节点「${node.name}」绑定的表单字段「${field.label}」必须为用户弹窗选择器（userPicker）字段`;
      }
    }
    const outs = outgoing(node.id);
    if (outs.length === 0) return `审批节点「${node.name}」至少需要一条出线`;
    const names = new Set<string>();
    for (const edge of outs) {
      const buttonName = (edge.button?.name ?? '').trim();
      if (!buttonName) return `审批节点「${node.name}」的出线「${edge.id}」必须配置审批按钮名称`;
      if (buttonName.length > MAX_NAME_LENGTH) return `连线「${edge.id}」的按钮名称不能超过 ${MAX_NAME_LENGTH} 个字符`;
      if (names.has(buttonName)) return `审批节点「${node.name}」的出线按钮名称重复：${buttonName}`;
      names.add(buttonName);
    }
  }
  if (incoming(end.id).length === 0) return '结束节点至少需要一条入线';
  // 可达性：全部节点必须从开始节点沿出线可达
  const reachable = new Set<string>([start.id]);
  const queue: string[] = [start.id];
  while (queue.length > 0) {
    const currentId = queue.shift()!;
    for (const edge of outgoing(currentId)) {
      if (!reachable.has(edge.targetNodeId)) {
        reachable.add(edge.targetNodeId);
        queue.push(edge.targetNodeId);
      }
    }
  }
  const unreachable = nodes.filter((node) => !reachable.has(node.id));
  if (unreachable.length > 0) {
    return `存在从开始节点不可达的节点：${unreachable.map((node) => node.name).join('、')}`;
  }
  // 每条路径须能到达结束节点：每个节点沿出线都能到达结束节点（允许成环）
  const canReachEnd = new Set<string>([end.id]);
  const reverseQueue: string[] = [end.id];
  while (reverseQueue.length > 0) {
    const currentId = reverseQueue.shift()!;
    for (const edge of incoming(currentId)) {
      if (!canReachEnd.has(edge.sourceNodeId)) {
        canReachEnd.add(edge.sourceNodeId);
        reverseQueue.push(edge.sourceNodeId);
      }
    }
  }
  const stuck = nodes.filter((node) => !canReachEnd.has(node.id));
  if (stuck.length > 0) {
    return `存在无法到达结束节点的节点：${stuck.map((node) => node.name).join('、')}`;
  }
  return null;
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
      r: 5,
      strokeWidth: 2,
      hover: { r: 8, fill: signal, fillOpacity: 0.35, stroke: signal },
    },
    anchorLine: { stroke: signal, strokeWidth: 2, strokeDasharray: '3,2' },
    edgeText: {
      color: cssToken('--lc-text-2'),
      fontSize: 12,
      textWidth: 120,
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
    edgeType: 'flow-edge',
    stopScrollGraph: true,
    // 鼠标滚轮直接缩放画布（范围 0.5–2.0，避免无限缩小/放大）
    stopZoomGraph: false,
    adjustEdge: false,
    textEdit: false,
    history: true,
  });
  lf.setZoomMiniSize(0.5);
  lf.setZoomMaxSize(2);
  // 连线 / 锚点 / 文本主题与当前主题令牌一致：常规连线为低饱和灰蓝，锚点与悬停为琥珀交互指示
  lf.setTheme(readFlowTheme() as unknown as Parameters<typeof lf.setTheme>[0]);
  lf.register({ type: 'flow-start', view: FlowStartView, model: FlowStartModel });
  lf.register({ type: 'flow-approval', view: FlowApprovalView, model: FlowApprovalModel });
  lf.register({ type: 'flow-end', view: FlowEndView, model: FlowEndModel });
  lf.register('flow-edge', () => ({ view: FlowEdgeView, model: FlowEdgeModel }));
  lf.on('node:click', (args: { data: { id: string } }) => {
    selectNode(args.data.id);
  });
  lf.on('edge:click', (args: { data: { id: string } }) => {
    selectEdge(args.data.id);
  });
  lf.on('blank:click', () => {
    clearSelection();
  });
  // 锚点拖拽连线创建成功：自动选中新连线，右侧面板直接编辑按钮名称/图标与抄送
  lf.on('anchor:drop', (args: { edgeModel?: { id: string } }) => {
    hint.value = '';
    if (args.edgeModel) selectEdge(args.edgeModel.id);
  });
  // 自环 / 重复连线 / 开始节点多出一条出线等规则拦截：在调色板提示原因
  lf.on('connection:not-allowed', (args: { msg?: string }) => {
    hint.value = args.msg || '不允许添加连线';
  });
  lfRef.value = lf;
  // 必须先 render 挂载画布（空图也要 render 一次），之后 addNode/addEdge 才会响应式渲染
  // 旧流程定义不载入画布（提示按新模型重新设计）
  const graphData =
    props.flow && props.flow.legacy ? { nodes: [], edges: [] } : definitionToGraphData(props.flow?.definition ?? null);
  lf.render(graphData);
  // 旧定义无锚点字段的边：记录 LogicFlow 就近回退解析出的锚点基线，保存时未改锚点则不写方向字段
  for (const model of lf.graphModel.edges) {
    const baseline = legacyAnchorBaselines.get(model.id);
    if (!baseline) continue;
    if (baseline.sourceLegacy) {
      baseline.sourceAnchorId = model.sourceAnchorId ?? null;
    }
    if (baseline.targetLegacy) {
      baseline.targetAnchorId = model.targetAnchorId ?? null;
    }
  }
  if (graphData.nodes.length > 0) {
    lf.fitView(30, 30);
  }
}

async function loadOptions(): Promise<void> {
  try {
    const options = await fetchFlowDesignerOptions();
    forms.value = options.forms;
    roles.value = options.roles;
    depts.value = options.depts ?? [];
  } catch (error) {
    errorMessage.value = error instanceof ApiError ? error.message : '流程设计候选项加载失败';
  }
}

onMounted(async () => {
  document.addEventListener('keydown', onDocumentKeydown);
  document.addEventListener('pointerdown', onDocumentPointerDown);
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
  document.removeEventListener('keydown', onDocumentKeydown);
  document.removeEventListener('pointerdown', onDocumentPointerDown);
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
  const targetFormId = props.contextForm ? props.contextForm.formId : formId.value;
  const definition = collectDefinition(lf);
  // 先做本地校验（重名、缺失出线、不可达结束、自环等命中即在设计器顶部提示，不发起请求）
  const validationError = validateFlow(definition, name.value.trim(), targetFormId, boundFormFields.value);
  if (validationError) {
    errorMessage.value = validationError;
    return;
  }
  const payload: FlowPayload = {
    name: name.value.trim(),
    formId: targetFormId,
    definition,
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
  <div ref="rootRef" class="flow-designer" data-testid="flow-designer">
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
      v-if="legacyMessage"
      type="warning"
      show-icon
      :closable="false"
      class="designer-alert"
      :title="legacyMessage"
      description="旧定义未载入画布：请按新模型重新绘制（仅开始 / 审批 / 结束节点，审批出线即审批按钮），保存后按新模型生效。"
      data-testid="flow-legacy-alert"
    />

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
          @dragend="onDragEnd"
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
          @dragend="onDragEnd"
          @click="addNode('approval')"
        >
          审批
        </button>
        <button
          type="button"
          class="palette-item palette-end"
          draggable="true"
          data-testid="flow-palette-end"
          @dragstart="onDragStart($event, 'end')"
          @dragend="onDragEnd"
          @click="addNode('end')"
        >
          结束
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

      <div class="canvas-wrap" data-testid="flow-canvas-wrap" @dragover="onDragOver" @drop="onDrop">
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
              <el-option label="指定组织" value="dept" />
              <el-option label="发起人部门负责人" value="deptLeader" />
              <el-option label="发起人自选" value="initiatorSelect" />
            </el-select>
            <template v-if="selectedNode.approverType === 'user'">
              <div class="field-label">指定成员</div>
              <UserPickerTrigger
                v-model="selectedNode.approverUserIds"
                multiple
                dialog-title="选择审批人"
                placeholder="选择审批人"
                testid="flow-approver-select"
                @change="applyApproverConfig"
              />
            </template>
            <template v-else-if="selectedNode.approverType === 'role'">
              <div class="field-label">指定角色（该角色下启用用户）</div>
              <RolePickerTrigger
                v-model="selectedNode.approverRoleIds"
                :options="roles"
                multiple
                dialog-title="选择审批角色"
                placeholder="选择角色"
                testid="flow-approver-role-select"
                @change="applyApproverConfig"
              />
            </template>
            <template v-else-if="selectedNode.approverType === 'dept'">
              <div class="field-label">指定组织（所选部门直属启用成员，不含子部门）</div>
              <DeptPickerTrigger
                v-model="selectedNode.approverDeptIds"
                :tree="depts"
                multiple
                dialog-title="选择审批部门"
                placeholder="选择部门（可多选）"
                testid="flow-approver-dept-select"
                @change="applyApproverConfig"
              />
            </template>
            <p v-else-if="selectedNode.approverType === 'deptLeader'" class="config-empty">
              审批人为发起人所属部门的负责人（发起人未归属部门或部门未设置负责人时提交会被阻断并提示）。
            </p>
            <template v-else>
              <div class="field-label">绑定表单字段（可选）</div>
              <el-select
                v-model="selectedNode.initiatorField"
                size="small"
                clearable
                placeholder="不绑定（提交时手动选择审批人）"
                data-testid="flow-initiator-field-select"
                @change="applyApproverConfig"
              >
                <el-option
                  v-for="field in initiatorFieldOptions"
                  :key="field.name"
                  :label="field.label"
                  :value="field.name"
                />
              </el-select>
              <p class="config-empty">
                绑定后提交时取该用户字段的值为审批人（多选字段展开全部所选用户）；不绑定则由发起人在提交时手动选择审批人。
              </p>
            </template>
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
            <p class="config-empty">
              审批节点每条出线即一个审批按钮：在画布上选中出线可编辑按钮名称、图标、审批备注与抄送。
            </p>
          </template>
          <p v-else-if="selectedNode.type === 'start'" class="config-empty">
            开始节点有且仅有一条出线（1 个连出点）：提交审批后沿该出线进入首个审批节点。
          </p>
          <p v-else class="config-empty">
            结束节点仅有一个连入点（可接受多条出线汇入，到达即审批通过）；结束节点不能有出线。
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
          <div class="config-title">{{ selectedEdge.fromApproval ? '审批出线（审批按钮）' : '连线' }}</div>
          <template v-if="selectedEdge.fromApproval">
            <div class="field-label">按钮名称（必填，节点内唯一）</div>
            <el-input
              v-model="selectedEdge.buttonName"
              size="small"
              maxlength="64"
              placeholder="如：同意 / 退回修改"
              data-testid="flow-edge-button-name"
              @input="applyEdgeButton"
              @change="applyEdgeButton"
            />
            <div class="field-label">按钮图标（可选）</div>
            <div class="button-icon-row">
              <ElementIconPicker
                :model-value="selectedEdge.buttonIcon"
                testid-prefix="flow-edge-button"
                @update:model-value="onEdgeButtonIconChange"
              />
              <el-button
                v-if="selectedEdge.buttonIcon"
                size="small"
                link
                type="primary"
                data-testid="flow-edge-button-icon-clear"
                @click="clearEdgeButtonIcon"
              >
                清除图标
              </el-button>
            </div>
            <div class="field-label">审批备注</div>
            <div class="comment-switch-row">
              <el-switch
                v-model="selectedEdge.commentEnabled"
                size="small"
                data-testid="flow-edge-comment-enabled-switch"
                @change="applyEdgeButton"
              />
              <span class="comment-switch-text">启用审批备注</span>
            </div>
            <p class="config-empty">
              开启后点击该出线对应的审批按钮先弹出备注输入框（可留空跳过），备注随动作写入审批历史；关闭时点击按钮直接执行。
            </p>
            <p class="config-empty" data-testid="flow-edge-button-tip">
              运行时待办按当前节点出线生成审批按钮组：点击按钮沿对应连线流转——指向结束=通过；指向更早审批节点=回到该节点重新审批；指向开始节点=退回发起人。
            </p>
          </template>
          <p v-else class="config-empty">开始节点的出线（提交后自动沿该线流转），可配置连线颜色与抄送。</p>
          <div class="field-label">连线颜色（可选，仅画布生效）</div>
          <div class="edge-color-row">
            <el-color-picker
              v-model="selectedEdge.color"
              size="small"
              :predefine="edgeColorPresets"
              data-testid="flow-edge-color-picker"
              @change="applyEdgeColor"
            />
            <div class="edge-color-swatches">
              <button
                v-for="preset in edgeColorPresets"
                :key="preset"
                type="button"
                class="edge-color-swatch"
                :class="{ 'is-active': selectedEdge.color === preset }"
                :style="{ background: preset }"
                :title="preset"
                :aria-label="`连线颜色 ${preset}`"
                :data-testid="`flow-edge-color-${preset.slice(1)}`"
                @click="applyEdgeColorPreset(preset)"
              ></button>
            </div>
            <el-button
              v-if="selectedEdge.color"
              size="small"
              link
              type="primary"
              data-testid="flow-edge-color-clear"
              @click="clearEdgeColor"
            >
              恢复默认
            </el-button>
          </div>
          <div class="field-label">抄送（可选）</div>
          <el-select v-model="selectedEdge.ccType" size="small" data-testid="flow-edge-cc-type" @change="applyEdgeCc">
            <el-option label="指定成员" value="user" />
            <el-option label="指定角色" value="role" />
            <el-option label="指定组织" value="dept" />
          </el-select>
          <template v-if="selectedEdge.ccType === 'user'">
            <UserPickerTrigger
              v-model="selectedEdge.ccUserIds"
              multiple
              dialog-title="选择抄送成员"
              placeholder="选择抄送成员（可空）"
              testid="flow-edge-cc-user-select"
              @change="applyEdgeCc"
            />
          </template>
          <template v-else-if="selectedEdge.ccType === 'role'">
            <RolePickerTrigger
              v-model="selectedEdge.ccRoleIds"
              :options="roles"
              multiple
              dialog-title="选择抄送角色"
              placeholder="选择抄送角色（可空）"
              testid="flow-edge-cc-role-select"
              @change="applyEdgeCc"
            />
          </template>
          <template v-else>
            <DeptPickerTrigger
              v-model="selectedEdge.ccDeptIds"
              :tree="depts"
              multiple
              dialog-title="选择抄送部门"
              placeholder="选择抄送部门（可空，可多选）"
              testid="flow-edge-cc-dept-select"
              @change="applyEdgeCc"
            />
          </template>
          <p class="config-empty">
            沿该线流转时为抄送人（角色按启用用户、组织按所选部门直属启用成员解析，不含子部门）生成抄送记录，不阻塞审批。
          </p>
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
            点击画布中的节点或连线进行配置（选中后可按 Delete / Backspace 删除）；点击或拖拽左侧调色板添加节点（开始 /
            审批 / 结束），从节点锚点拖拽到目标节点连接连线。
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

.palette-end {
  border-color: var(--lc-flow-end-stroke);
  background: var(--lc-flow-end-fill);
  color: var(--lc-flow-end-text);
}

.palette-item:hover {
  border-color: var(--lc-signal);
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

/* 锚点连线入口：选中或悬停节点时圆点清晰可见，不改动锚点坐标定位 */
.canvas :deep(.lf-anchor .lf-node-anchor) {
  cursor: crosshair;
  pointer-events: all;
}

.canvas :deep(.lf-node:hover .lf-anchor .lf-node-anchor),
.canvas :deep(.lf-node-selected .lf-anchor .lf-node-anchor) {
  fill: var(--lc-flow-anchor-fill);
  stroke: var(--lc-signal);
  stroke-width: 2px;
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

.comment-switch-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.comment-switch-text {
  font-size: 12px;
  color: var(--lc-text-3);
}

.button-icon-row {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
}

.button-icon-row :deep(.icon-picker-trigger) {
  min-width: 0;
  width: 100%;
  box-sizing: border-box;
}

.edge-color-row {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 6px;
}

.edge-color-swatches {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}

.edge-color-swatch {
  width: 18px;
  height: 18px;
  padding: 0;
  border: 1px solid var(--lc-border-strong);
  border-radius: 4px;
  cursor: pointer;
}

.edge-color-swatch.is-active {
  outline: 2px solid var(--lc-signal);
  outline-offset: 1px;
}

.config-delete {
  margin-top: 8px;
}
</style>
