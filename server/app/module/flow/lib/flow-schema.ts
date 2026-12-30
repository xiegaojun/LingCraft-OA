import { ApiError } from '../../../lib/api_response.ts';
import { isPlainObject } from '../../../lib/validation.ts';
import type { FilterOperator } from '../../../lib/condition_value.ts';
import { isElementIconName } from '../../../lib/element-icons.ts';

/**
 * 流程定义 JSON DSL（ADR-0004 自研审批引擎；v3 语义见 ADR-0013）。
 *
 * v3（当前可保存的定义）：
 * - 节点仅支持 start（开始）/ approval（审批）/ end（结束）；抄送节点与条件分支节点已删除；
 * - 开始节点有且仅有一条出线；结束节点无出线（单连入锚点）；审批节点至少一条出线；
 * - 连线统一为普通单向箭头，审批节点的每条出线绑定一个审批按钮（button：名称必填且同一节点内唯一，图标可选）；
 *   审批备注开关在出线按钮上配置（button.commentEnabled，默认关）；连线可选配置画布颜色（color，#RRGGBB）；
 * - 连线可选配置抄送（cc：指定成员 / 指定角色 / 指定组织），沿该线流转时为解析后的收件人生成抄送记录（不阻塞）；
 * - 禁止自环、允许成环；全部节点从开始节点可达，且每个节点都能沿出线到达结束节点；
 * - 运行时按目标节点语义流转：目标结束 = 通过完成；目标更早审批节点 = 回到该节点重新审批（历史保留）；
 *   目标开始节点 = 退回发起人（实例置已驳回，可重新提交）。
 *
 * 兼容：旧版 DSL v1（含抄送 / 条件节点、条件表达式、退回线、按钮目录配置）不再接受保存，
 * 保存返回 400 并提示按新模型重新设计；相关类型与求值/图辅助函数仅保留用于在途实例快照继续按旧语义走完。
 */
export type FlowNodeType = 'start' | 'approval' | 'end';

/** 旧版 DSL v1 节点类型（仅用于在途实例快照兼容） */
export type LegacyFlowNodeType = 'cc' | 'condition';

/** 条件逻辑分组：and（全部规则命中）/ or（任一规则命中）（旧版 DSL 条件分支快照） */
export type ConditionLogic = 'and' | 'or';

/** 结构化条件规则：字段 + 运算符 + 值（旧版 DSL 条件分支快照） */
export interface FlowConditionRule {
  field: string;
  operator: FilterOperator;
  /** 规范化后的比较值（between 为 [start, end] 两元素数组；in/notIn 为非空数组；isNull/notNull 为 null） */
  value: unknown;
}

export interface FlowCondition {
  logic: ConditionLogic;
  rules: FlowConditionRule[];
}

/** 多人审批方式：or = 或签（任一审批人同意即通过，默认）；and = 会签（全部审批人同意才通过） */
export type MultiMode = 'or' | 'and';

/** 审批人配置（可辨识联合：指定成员 / 指定角色 / 指定组织[部门直属启用成员] / 发起人部门负责人 / 发起人自选） */
export type ApproverConfig =
  | { type: 'user'; userIds: number[] }
  | { type: 'role'; roleIds: number[] }
  | { type: 'dept'; deptIds: number[] }
  | { type: 'deptLeader' }
  | { type: 'initiatorSelect'; initiatorField?: string };

/** 抄送人配置（可辨识联合：指定成员 / 指定角色 / 指定组织[部门直属启用成员]） */
export type CcConfig =
  { type: 'user'; userIds: number[] } | { type: 'role'; roleIds: number[] } | { type: 'dept'; deptIds: number[] };

export interface FlowNodeBase {
  id: string;
  name: string;
  x: number;
  y: number;
}

export interface FlowStartNode extends FlowNodeBase {
  type: 'start';
}

export interface FlowApprovalNode extends FlowNodeBase {
  type: 'approval';
  /** 审批人配置（审批人解析后的实例快照为 user 类型） */
  approver: ApproverConfig;
  /** 多人审批方式：or 或签（默认）/ and 会签 */
  multiMode: MultiMode;
  /**
   * 审批备注开关（节点级旧字段，默认关）：v3 新定义已迁至审批出线 button.commentEnabled；
   * 仅保留用于旧流程自动迁移与在途实例快照兼容，缺该字段时按关处理。
   */
  commentEnabled?: boolean;
}

export interface FlowEndNode extends FlowNodeBase {
  type: 'end';
}

export type FlowNode = FlowStartNode | FlowApprovalNode | FlowEndNode;

/** 旧版抄送节点（DSL v1 快照，仅用于在途实例兼容；不可再保存） */
export interface FlowCcNode extends FlowNodeBase {
  type: 'cc';
  /** 抄送人配置（提交时解析后的实例快照为 user 类型） */
  recipients: CcConfig;
}

/** 旧版条件分支节点（DSL v1 快照，仅用于在途实例兼容；不可再保存） */
export interface FlowConditionNode extends FlowNodeBase {
  type: 'condition';
}

export type StoredFlowNode = FlowNode | FlowCcNode | FlowConditionNode;

/** 连线绑定的审批按钮（v3）：名称必填（同一审批节点出线内唯一）、图标可选（Element 图标名）、审批备注开关可选（默认关） */
export interface FlowEdgeButton {
  name: string;
  icon: string | null;
  /** 是否启用审批备注（默认关）：开启后点击该按钮先弹出备注输入框（可留空跳过） */
  commentEnabled?: boolean;
}

/** 连线出入线锚点方向（设计器画布四向；缺省表示旧定义，按离对方节点最近的锚点回退） */
export type FlowAnchorDirection = 'top' | 'right' | 'bottom' | 'left';

export const FLOW_ANCHOR_DIRECTIONS: readonly FlowAnchorDirection[] = ['top', 'right', 'bottom', 'left'];

/** 连线（v3 普通单向箭头）：审批节点出线必须绑定按钮；可配置画布颜色与抄送（沿该线流转时生成抄送记录，不阻塞） */
export interface FlowEdge {
  id: string;
  sourceNodeId: string;
  targetNodeId: string;
  /** 出线锚点方向（可选；开始节点只允许 right，审批节点四向均可；缺省表示旧定义按就近锚点回退） */
  sourceAnchor?: FlowAnchorDirection;
  /** 入线锚点方向（可选；结束节点只允许 left，审批节点四向均可；缺省表示旧定义按就近锚点回退） */
  targetAnchor?: FlowAnchorDirection;
  /** 审批按钮（审批节点的每条出线必填；开始节点出线可省略） */
  button?: FlowEdgeButton;
  /** 连线画布颜色（#RRGGBB，仅设计器画布生效；缺省使用主题色） */
  color?: string;
  /** 连线抄送配置（可空；提交时解析为 user 类型快照） */
  cc?: CcConfig;
}

/** 旧版连线按钮配置（按钮目录 buttonId + 本地覆盖 label/icon/visible；仅旧快照兼容） */
export interface LegacyFlowEdgeButton {
  buttonId: number | null;
  label: string | null;
  icon: string | null;
  visible: boolean;
}

/** 旧版连线（普通连线 / 退回线 / 条件分支出线；仅旧快照兼容） */
export interface LegacyFlowEdge {
  id: string;
  sourceNodeId: string;
  targetNodeId: string;
  condition?: FlowCondition;
  type?: 'return';
  button?: LegacyFlowEdgeButton;
}

export type StoredFlowEdge = FlowEdge | LegacyFlowEdge;

export const FLOW_DSL_VERSION = 3 as const;

/** 旧流程定义保存拒绝与读取提示文案（提示按新模型重新设计） */
export const LEGACY_FLOW_MESSAGE =
  '流程定义已升级：不再支持抄送节点、条件分支节点与退回线，请按新模型重新设计流程（节点仅保留开始/审批/结束，连线即审批按钮）';

export interface FlowDefinition {
  version: typeof FLOW_DSL_VERSION;
  nodes: FlowNode[];
  edges: FlowEdge[];
}

/** 旧版 DSL v1 定义/快照（仅用于在途实例兼容与旧定义识别） */
export interface LegacyFlowDefinition {
  version: 1;
  nodes: StoredFlowNode[];
  edges: LegacyFlowEdge[];
}

export type StoredFlowDefinition = FlowDefinition | LegacyFlowDefinition;

const MAX_NAME_LENGTH = 64;
const MAX_NODE_ID_LENGTH = 64;

function parseNodeIdText(raw: unknown, label: string): string {
  if (typeof raw !== 'string' || raw.trim() === '') {
    throw new ApiError(400, `${label}不能为空`);
  }
  const text = raw.trim();
  if (text.length > MAX_NODE_ID_LENGTH) {
    throw new ApiError(400, `${label}过长（最多 ${MAX_NODE_ID_LENGTH} 个字符）`);
  }
  return text;
}

function positiveIntList(raw: unknown, prefix: string, label: string): number[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new ApiError(400, `${prefix}的${label}不能为空`);
  }
  const ids: number[] = [];
  for (const item of raw) {
    if (typeof item !== 'number' || !Number.isSafeInteger(item) || item <= 0) {
      throw new ApiError(400, `${prefix}的${label} ID 不合法：${String(item)}`);
    }
    if (!ids.includes(item)) {
      ids.push(item);
    }
  }
  return ids;
}

/** 审批人配置规范化：指定成员（user；兼容旧版 users）/ 指定角色 / 指定组织 / 发起人部门负责人 / 发起人自选 */
function normalizeApprover(raw: unknown, nodeName: string): ApproverConfig {
  const prefix = `审批节点「${nodeName}」`;
  if (!isPlainObject(raw)) {
    throw new ApiError(400, `审批节点「${nodeName}」缺少审批人配置`);
  }
  const type = raw.type;
  switch (type) {
    case 'user':
    case 'users':
      return { type: 'user', userIds: positiveIntList(raw.userIds, prefix, '审批人') };
    case 'role':
      return { type: 'role', roleIds: positiveIntList(raw.roleIds, prefix, '审批角色') };
    case 'dept':
      return { type: 'dept', deptIds: positiveIntList(raw.deptIds, prefix, '审批部门') };
    case 'deptLeader':
      return { type: 'deptLeader' };
    case 'initiatorSelect': {
      const field = normalizeInitiatorField(raw.initiatorField, nodeName);
      return field ? { type: 'initiatorSelect', initiatorField: field } : { type: 'initiatorSelect' };
    }
    default:
      throw new ApiError(400, `审批节点「${nodeName}」的审批人类型不合法：${String(type)}`);
  }
}

/**
 * 发起人自选绑定表单字段规范化（可选，缺省/空白视为未绑定）：
 * 仅接受字符串且长度不超过 64，其它类型或超长返回 400。
 */
function normalizeInitiatorField(raw: unknown, nodeName: string): string | undefined {
  if (raw === undefined || raw === null) {
    return undefined;
  }
  if (typeof raw !== 'string') {
    throw new ApiError(400, `审批节点「${nodeName}」的发起人自选绑定字段必须是字符串`);
  }
  const field = raw.trim();
  if (field === '') {
    return undefined;
  }
  if (field.length > 64) {
    throw new ApiError(400, `审批节点「${nodeName}」的发起人自选绑定字段过长（最多 64 个字符）`);
  }
  return field;
}

/**
 * 多人审批方式规范化：缺省为 or（或签，默认）；
 * 兼容旧版别名 any → or、all → and，规范值统一为 or / and。
 */
function normalizeMultiMode(raw: unknown, nodeName: string): MultiMode {
  if (raw === undefined || raw === null || raw === '') {
    return 'or';
  }
  if (raw === 'or' || raw === 'any') {
    return 'or';
  }
  if (raw === 'and' || raw === 'all') {
    return 'and';
  }
  throw new ApiError(400, `审批节点「${nodeName}」的多人审批方式不合法：${String(raw)}`);
}

/**
 * 审批备注开关规范化：缺省（undefined / null）为关（向后兼容旧定义），
 * 仅接受布尔值，其它值返回 400。
 */
function normalizeCommentEnabled(raw: unknown, label: string): boolean {
  if (raw === undefined || raw === null) {
    return false;
  }
  if (typeof raw !== 'boolean') {
    throw new ApiError(400, `${label}的审批备注开关不合法：${String(raw)}`);
  }
  return raw;
}

function normalizeNode(raw: unknown, seenIds: Set<string>): FlowNode {
  if (!isPlainObject(raw)) {
    throw new ApiError(400, '流程定义格式错误：节点格式错误');
  }
  if (typeof raw.id !== 'string' && typeof raw.id !== 'number') {
    throw new ApiError(400, '流程定义格式错误：节点缺少 ID');
  }
  const id = parseNodeIdText(String(raw.id), '节点 ID');
  if (seenIds.has(id)) {
    throw new ApiError(400, `节点 ID 重复：${id}`);
  }
  seenIds.add(id);
  const type = raw.type;
  if (type !== 'start' && type !== 'approval' && type !== 'end') {
    throw new ApiError(400, `节点类型不合法：${String(type)}`);
  }
  if (typeof raw.name !== 'string' || raw.name.trim() === '') {
    throw new ApiError(400, `节点「${id}」缺少名称`);
  }
  const name = raw.name.trim();
  if (name.length > MAX_NAME_LENGTH) {
    throw new ApiError(400, `节点名称过长（最多 ${MAX_NAME_LENGTH} 个字符）`);
  }
  const x = raw.x === undefined || raw.x === null ? 0 : raw.x;
  const y = raw.y === undefined || raw.y === null ? 0 : raw.y;
  if (typeof x !== 'number' || !Number.isFinite(x) || typeof y !== 'number' || !Number.isFinite(y)) {
    throw new ApiError(400, `节点「${name}」坐标不合法`);
  }
  if (type === 'approval') {
    return {
      id,
      type,
      name,
      x,
      y,
      approver: normalizeApprover(raw.approver, name),
      multiMode: normalizeMultiMode(raw.multiMode, name),
      commentEnabled: normalizeCommentEnabled(raw.commentEnabled, `审批节点「${name}」`),
    };
  }
  return { id, type, name, x, y };
}

/** 旧版 DSL 特征检测：抄送/条件节点、退回线、连线条件、按钮目录配置（旧按钮按钮字段） */
function hasLegacyFeatures(raw: Record<string, unknown>): boolean {
  const nodes = Array.isArray(raw.nodes) ? raw.nodes : [];
  for (const node of nodes) {
    if (isPlainObject(node) && (node.type === 'cc' || node.type === 'condition')) {
      return true;
    }
  }
  const edges = Array.isArray(raw.edges) ? raw.edges : [];
  for (const edge of edges) {
    if (!isPlainObject(edge)) {
      continue;
    }
    if (edge.type === 'return') {
      return true;
    }
    if (edge.condition !== undefined && edge.condition !== null) {
      return true;
    }
    if (
      isPlainObject(edge.button) &&
      ('buttonId' in edge.button || 'label' in edge.button || 'visible' in edge.button)
    ) {
      return true;
    }
  }
  return false;
}

/** 已保存/已提交的定义是否为旧流程定义（非 v3 DSL，需按新模型重新设计） */
export function isLegacyFlowDefinition(raw: unknown): boolean {
  if (!isPlainObject(raw)) {
    return false;
  }
  if (raw.version === FLOW_DSL_VERSION) {
    return hasLegacyFeatures(raw);
  }
  return true;
}

/** 运行时快照是否为 v3 定义（决定引擎按 v3 目标节点语义还是旧版语义流转） */
export function isV3FlowDefinition(definition: StoredFlowDefinition): definition is FlowDefinition {
  return definition.version === FLOW_DSL_VERSION;
}

/** 规范化 v3 连线按钮配置：名称必填且 ≤64，图标可选（Element 图标名或 null/空） */
function normalizeEdgeButton(raw: unknown, edgeId: string): FlowEdgeButton | undefined {
  if (raw === undefined || raw === null) {
    return undefined;
  }
  if (!isPlainObject(raw)) {
    throw new ApiError(400, `连线「${edgeId}」的按钮配置格式错误`);
  }
  if ('buttonId' in raw || 'label' in raw || 'visible' in raw) {
    throw new ApiError(400, LEGACY_FLOW_MESSAGE);
  }
  const rawName = raw.name;
  const name = typeof rawName === 'string' ? rawName.trim() : '';
  if (!name) {
    throw new ApiError(400, `连线「${edgeId}」的出线必须配置审批按钮名称`);
  }
  if (name.length > MAX_NAME_LENGTH) {
    throw new ApiError(400, `连线「${edgeId}」的按钮名称不能超过 ${MAX_NAME_LENGTH} 个字符`);
  }
  let icon: string | null = null;
  const rawIcon = raw.icon;
  if (rawIcon !== undefined && rawIcon !== null) {
    if (typeof rawIcon !== 'string') {
      throw new ApiError(400, `连线「${edgeId}」的按钮图标格式错误`);
    }
    const trimmed = rawIcon.trim();
    if (trimmed.length > MAX_NAME_LENGTH) {
      throw new ApiError(400, `连线「${edgeId}」的按钮图标不能超过 ${MAX_NAME_LENGTH} 个字符`);
    }
    if (trimmed !== '' && !isElementIconName(trimmed)) {
      throw new ApiError(400, `连线「${edgeId}」的按钮图标不合法：${trimmed}`);
    }
    icon = trimmed === '' ? null : trimmed;
  }
  const commentEnabled = normalizeCommentEnabled(raw.commentEnabled, `连线「${edgeId}」`);
  return { name, icon, commentEnabled };
}

/** 规范化 v3 连线画布颜色：缺省/空白为 undefined；仅接受 #RRGGBB 并统一大写 */
function normalizeEdgeColor(raw: unknown, edgeId: string): string | undefined {
  if (raw === undefined || raw === null || raw === '') {
    return undefined;
  }
  if (typeof raw !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(raw.trim())) {
    throw new ApiError(400, `连线「${edgeId}」的颜色格式不正确：${String(raw)}`);
  }
  return raw.trim().toUpperCase();
}

/** 规范化 v3 连线锚点方向：缺省（undefined / null）为未配置；其余必须是 top/right/bottom/left 枚举值 */
function normalizeEdgeAnchor(
  raw: unknown,
  edgeId: string,
  label: '出线方向' | '入线方向',
): FlowAnchorDirection | undefined {
  if (raw === undefined || raw === null) {
    return undefined;
  }
  if (typeof raw !== 'string' || !FLOW_ANCHOR_DIRECTIONS.includes(raw as FlowAnchorDirection)) {
    throw new ApiError(400, `连线「${edgeId}」的${label}不合法：${String(raw)}`);
  }
  return raw as FlowAnchorDirection;
}

/** 规范化 v3 连线抄送配置：可空；指定成员（user；兼容旧版 users）/ 指定角色 / 指定组织 */
function normalizeEdgeCc(raw: unknown, edgeId: string): CcConfig | undefined {
  if (raw === undefined || raw === null) {
    return undefined;
  }
  if (!isPlainObject(raw)) {
    throw new ApiError(400, `连线「${edgeId}」的抄送配置格式错误`);
  }
  const type = raw.type;
  switch (type) {
    case 'user':
    case 'users':
      return { type: 'user', userIds: positiveIntList(raw.userIds, `连线「${edgeId}」`, '抄送人') };
    case 'role':
      return { type: 'role', roleIds: positiveIntList(raw.roleIds, `连线「${edgeId}」`, '抄送角色') };
    case 'dept':
      return { type: 'dept', deptIds: positiveIntList(raw.deptIds, `连线「${edgeId}」`, '抄送部门') };
    default:
      throw new ApiError(400, `连线「${edgeId}」的抄送人类型不合法：${String(type)}`);
  }
}

interface RawFlowEdge {
  id: string;
  sourceNodeId: string;
  targetNodeId: string;
  rawSourceAnchor: unknown;
  rawTargetAnchor: unknown;
  rawButton: unknown;
  rawColor: unknown;
  rawCc: unknown;
}

function normalizeEdges(raw: unknown): RawFlowEdge[] {
  if (!Array.isArray(raw)) {
    throw new ApiError(400, '流程定义格式错误：缺少连线列表');
  }
  const edges: RawFlowEdge[] = [];
  const seenIds = new Set<string>();
  const seenPairs = new Set<string>();
  for (const item of raw) {
    if (!isPlainObject(item)) {
      throw new ApiError(400, '流程定义格式错误：连线格式错误');
    }
    const id = parseNodeIdText(item.id, '连线 ID');
    if (seenIds.has(id)) {
      throw new ApiError(400, `连线 ID 重复：${id}`);
    }
    seenIds.add(id);
    const sourceNodeId = typeof item.sourceNodeId === 'string' ? item.sourceNodeId.trim() : '';
    const targetNodeId = typeof item.targetNodeId === 'string' ? item.targetNodeId.trim() : '';
    if (!sourceNodeId) {
      throw new ApiError(400, `连线「${id}」缺少起点节点`);
    }
    if (!targetNodeId) {
      throw new ApiError(400, `连线「${id}」缺少终点节点`);
    }
    if (sourceNodeId === targetNodeId) {
      throw new ApiError(400, `连线不能连接节点自身：${sourceNodeId}`);
    }
    const rawType = item.type;
    if (rawType !== undefined && rawType !== null && rawType !== 'normal') {
      throw new ApiError(400, `连线「${id}」的类型不合法：${String(rawType)}`);
    }
    const pair = `${sourceNodeId} → ${targetNodeId}`;
    if (seenPairs.has(pair)) {
      throw new ApiError(400, `存在重复连线：${pair}`);
    }
    seenPairs.add(pair);
    edges.push({
      id,
      sourceNodeId,
      targetNodeId,
      rawSourceAnchor: item.sourceAnchor,
      rawTargetAnchor: item.targetAnchor,
      rawButton: item.button,
      rawColor: item.color,
      rawCc: item.cc,
    });
  }
  return edges;
}

/**
 * 规范化并校验 v3 流程定义（纯结构校验，不查库）：
 * - 旧定义（version 1 / 含抄送/条件节点、退回线、连线条件、旧按钮目录配置）拒绝并提示按新模型重新设计；
 * - 节点：仅 start / approval / end，ID 唯一，名称必填，坐标合法；审批节点含审批人配置与多人审批方式（缺省 or）；
 * - 连线：ID 唯一、起止节点存在、不得自环/重复；审批节点的每条出线必须绑定按钮（名称必填且节点内唯一、图标可选、
 *   审批备注开关可选）；连线可配置画布颜色（#RRGGBB）、抄送（指定成员/角色/组织）；开始节点出线可省略按钮；
 *   存量节点级 commentEnabled 自动迁移到该节点所有审批出线，输出定义不再保留节点级字段；
 * - 图：开始/结束各 1 个，至少 1 个审批节点；开始节点有且仅有一条出线；结束节点无出线且至少一条入线；
 *   每个审批节点至少一条出线；全部节点从开始节点可达；允许成环但每个节点都能到达结束节点；禁止自环。
 */
export function normalizeFlowDefinition(raw: unknown): FlowDefinition {
  if (!isPlainObject(raw)) {
    throw new ApiError(400, '流程定义格式错误：缺少流程定义');
  }
  if (raw.version === 1 || hasLegacyFeatures(raw)) {
    throw new ApiError(400, LEGACY_FLOW_MESSAGE);
  }
  if (raw.version !== undefined && raw.version !== null && raw.version !== FLOW_DSL_VERSION) {
    throw new ApiError(400, `流程定义版本不合法：${String(raw.version)}`);
  }
  if (!Array.isArray(raw.nodes)) {
    throw new ApiError(400, '流程定义格式错误：缺少节点列表');
  }
  if (!Array.isArray(raw.edges)) {
    throw new ApiError(400, '流程定义格式错误：缺少连线列表');
  }
  const seenNodeIds = new Set<string>();
  const nodes = raw.nodes.map((item) => normalizeNode(item, seenNodeIds));
  const rawEdges = normalizeEdges(raw.edges);

  const nodeById = new Map(nodes.map((node) => [node.id, node]));
  for (const edge of rawEdges) {
    if (!nodeById.has(edge.sourceNodeId)) {
      throw new ApiError(400, `连线「${edge.id}」的起点节点不存在：${edge.sourceNodeId}`);
    }
    if (!nodeById.has(edge.targetNodeId)) {
      throw new ApiError(400, `连线「${edge.id}」的终点节点不存在：${edge.targetNodeId}`);
    }
  }

  const edges: FlowEdge[] = rawEdges.map((edge) => {
    const source = nodeById.get(edge.sourceNodeId)!;
    const target = nodeById.get(edge.targetNodeId)!;
    const button = normalizeEdgeButton(edge.rawButton, edge.id);
    if (source.type === 'approval' && !button) {
      throw new ApiError(400, `审批节点「${source.name}」的出线「${edge.id}」必须配置审批按钮名称`);
    }
    const cc = normalizeEdgeCc(edge.rawCc, edge.id);
    const color = normalizeEdgeColor(edge.rawColor, edge.id);
    const sourceAnchor = normalizeEdgeAnchor(edge.rawSourceAnchor, edge.id, '出线方向');
    if (sourceAnchor && source.type === 'start' && sourceAnchor !== 'right') {
      throw new ApiError(400, `连线「${edge.id}」的出线方向不合法：开始节点只允许 right`);
    }
    const targetAnchor = normalizeEdgeAnchor(edge.rawTargetAnchor, edge.id, '入线方向');
    if (targetAnchor && target.type === 'end' && targetAnchor !== 'left') {
      throw new ApiError(400, `连线「${edge.id}」的入线方向不合法：结束节点只允许 left`);
    }
    const normalized: FlowEdge = {
      id: edge.id,
      sourceNodeId: edge.sourceNodeId,
      targetNodeId: edge.targetNodeId,
    };
    if (sourceAnchor) {
      normalized.sourceAnchor = sourceAnchor;
    }
    if (targetAnchor) {
      normalized.targetAnchor = targetAnchor;
    }
    if (button) {
      normalized.button = button;
    }
    if (color) {
      normalized.color = color;
    }
    if (cc) {
      normalized.cc = cc;
    }
    return normalized;
  });

  const starts = nodes.filter((node) => node.type === 'start');
  if (starts.length !== 1) {
    throw new ApiError(400, `流程必须有且仅有一个开始节点（当前 ${starts.length} 个）`);
  }
  const ends = nodes.filter((node) => node.type === 'end');
  if (ends.length !== 1) {
    throw new ApiError(400, `流程必须有且仅有一个结束节点（当前 ${ends.length} 个）`);
  }
  const approvals = nodes.filter((node) => node.type === 'approval');
  if (approvals.length === 0) {
    throw new ApiError(400, '流程至少需要一个审批节点');
  }
  const start = starts[0];
  const end = ends[0];

  const outgoing = new Map<string, FlowEdge[]>();
  const incoming = new Map<string, FlowEdge[]>();
  for (const edge of edges) {
    outgoing.set(edge.sourceNodeId, [...(outgoing.get(edge.sourceNodeId) ?? []), edge]);
    incoming.set(edge.targetNodeId, [...(incoming.get(edge.targetNodeId) ?? []), edge]);
  }

  if ((outgoing.get(start.id) ?? []).length !== 1) {
    throw new ApiError(400, '开始节点必须有且仅有一条出线');
  }
  if ((outgoing.get(end.id) ?? []).length > 0) {
    throw new ApiError(400, '结束节点不能有出线');
  }
  for (const node of approvals) {
    const outs = outgoing.get(node.id) ?? [];
    if (outs.length === 0) {
      throw new ApiError(400, `审批节点「${node.name}」至少需要一条出线`);
    }
    const names = new Set<string>();
    for (const edge of outs) {
      const name = edge.button?.name ?? '';
      if (!name) {
        throw new ApiError(400, `审批节点「${node.name}」的出线「${edge.id}」必须配置审批按钮名称`);
      }
      if (names.has(name)) {
        throw new ApiError(400, `审批节点「${node.name}」的出线按钮名称重复：${name}`);
      }
      names.add(name);
    }
  }
  if ((incoming.get(end.id) ?? []).length === 0) {
    throw new ApiError(400, '结束节点至少需要一条入线');
  }

  // 可达性：全部节点必须从开始节点沿出线可达
  const reachable = new Set<string>([start.id]);
  const queue: string[] = [start.id];
  while (queue.length > 0) {
    const currentId = queue.shift()!;
    for (const edge of outgoing.get(currentId) ?? []) {
      if (!reachable.has(edge.targetNodeId)) {
        reachable.add(edge.targetNodeId);
        queue.push(edge.targetNodeId);
      }
    }
  }
  const unreachable = nodes.filter((node) => !reachable.has(node.id));
  if (unreachable.length > 0) {
    throw new ApiError(400, `存在从开始节点不可达的节点：${unreachable.map((node) => node.name).join('、')}`);
  }

  // 每条路径须能到达结束节点：等价于每个节点沿出线都能到达结束节点（允许有出口的环）
  const canReachEnd = new Set<string>([end.id]);
  const reverseQueue: string[] = [end.id];
  while (reverseQueue.length > 0) {
    const currentId = reverseQueue.shift()!;
    for (const edge of incoming.get(currentId) ?? []) {
      if (!canReachEnd.has(edge.sourceNodeId)) {
        canReachEnd.add(edge.sourceNodeId);
        reverseQueue.push(edge.sourceNodeId);
      }
    }
  }
  const stuck = nodes.filter((node) => !canReachEnd.has(node.id));
  if (stuck.length > 0) {
    throw new ApiError(400, `存在无法到达结束节点的节点：${stuck.map((node) => node.name).join('、')}`);
  }

  // 存量节点级审批备注开关自动迁移到该节点所有审批出线；迁移后节点不再保留旧字段
  for (const edge of edges) {
    const source = nodeById.get(edge.sourceNodeId);
    if (source?.type === 'approval' && source.commentEnabled === true && edge.button) {
      edge.button.commentEnabled = true;
    }
  }
  const migratedNodes = nodes.map((node) => {
    if (node.type !== 'approval') return node;
    const { commentEnabled: _legacyCommentEnabled, ...rest } = node;
    return rest;
  });

  return { version: FLOW_DSL_VERSION, nodes: migratedNodes, edges };
}

function toComparable(value: unknown): number | string | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === 'boolean') {
    return value ? 1 : 0;
  }
  if (typeof value === 'string' && value !== '') {
    return value;
  }
  return null;
}

/** 比较两个值：数字按数值、字符串按字典序（日期/日期时间/流水号格式可直接比较）；不可比较返回 null */
function compareValues(actual: unknown, expected: unknown): number | null {
  const a = toComparable(actual);
  const b = toComparable(expected);
  if (a === null || b === null) {
    return null;
  }
  if (typeof a === 'number' && typeof b === 'number') {
    return a - b;
  }
  if (typeof a === 'number' && typeof b === 'string') {
    const num = Number(b);
    return Number.isFinite(num) ? a - num : null;
  }
  if (typeof a === 'string' && typeof b === 'number') {
    const num = Number(a);
    return Number.isFinite(num) ? num - b : null;
  }
  const left = String(a);
  const right = String(b);
  return left < right ? -1 : left > right ? 1 : 0;
}

function valuesEqual(actual: unknown, expected: unknown): boolean {
  if (typeof actual === 'boolean' || typeof expected === 'boolean') {
    const left = typeof actual === 'boolean' ? actual : Number(actual) === 1;
    const right = typeof expected === 'boolean' ? expected : Number(expected) === 1;
    return left === right;
  }
  if (typeof actual === 'number' || typeof expected === 'number') {
    const left = Number(actual);
    const right = Number(expected);
    return Number.isFinite(left) && Number.isFinite(right) && left === right;
  }
  return String(actual) === String(expected);
}

function containsValue(actual: unknown, expected: unknown): boolean {
  const target = String(expected);
  if (Array.isArray(actual)) {
    return actual.some((item) => String(item) === target);
  }
  if (typeof actual === 'string') {
    return actual.includes(target);
  }
  return false;
}

function isEmptyValue(actual: unknown): boolean {
  return actual === null || actual === undefined || actual === '' || (Array.isArray(actual) && actual.length === 0);
}

function inValues(actual: unknown, expected: unknown): boolean {
  const list = Array.isArray(expected) ? expected : [];
  if (Array.isArray(actual)) {
    return actual.some((item) => list.some((expectedItem) => valuesEqual(item, expectedItem)));
  }
  return list.some((expectedItem) => valuesEqual(actual, expectedItem));
}

/**
 * 单条规则求值（15 种运算符；仅用于旧版条件分支出线快照在途兼容）：
 * - isNull / notNull 按记录字段值是否为空判定（null/undefined/空串/空数组视为空）；
 * - 其余运算符在记录字段值为空时一律不命中（包括 ne / notIn / notContains）。
 */
function evaluateRule(rule: FlowConditionRule, actual: unknown): boolean {
  if (rule.operator === 'isNull') {
    return isEmptyValue(actual);
  }
  if (rule.operator === 'notNull') {
    return !isEmptyValue(actual);
  }
  if (isEmptyValue(actual)) {
    return false;
  }
  switch (rule.operator) {
    case 'eq':
      return valuesEqual(actual, rule.value);
    case 'ne':
      return !valuesEqual(actual, rule.value);
    case 'contains':
      return containsValue(actual, rule.value);
    case 'notContains':
      return !containsValue(actual, rule.value);
    case 'startsWith':
      return typeof actual === 'string' && actual.startsWith(String(rule.value));
    case 'endsWith':
      return typeof actual === 'string' && actual.endsWith(String(rule.value));
    case 'gt': {
      const compared = compareValues(actual, rule.value);
      return compared !== null && compared > 0;
    }
    case 'gte': {
      const compared = compareValues(actual, rule.value);
      return compared !== null && compared >= 0;
    }
    case 'lt': {
      const compared = compareValues(actual, rule.value);
      return compared !== null && compared < 0;
    }
    case 'lte': {
      const compared = compareValues(actual, rule.value);
      return compared !== null && compared <= 0;
    }
    case 'between': {
      const [start, end] = Array.isArray(rule.value) ? rule.value : [undefined, undefined];
      const lower = compareValues(actual, start);
      const upper = compareValues(actual, end);
      return lower !== null && upper !== null && lower >= 0 && upper <= 0;
    }
    case 'in':
      return inValues(actual, rule.value);
    case 'notIn':
      return !inValues(actual, rule.value);
    default:
      return false;
  }
}

/** 结构化条件求值（仅旧版条件分支出线快照在途兼容）：按 logic（and/or）组合各规则 */
export function evaluateCondition(condition: FlowCondition, recordValues: Record<string, unknown>): boolean {
  const results = condition.rules.map((rule) => evaluateRule(rule, recordValues[rule.field]));
  return condition.logic === 'or' ? results.some(Boolean) : results.every(Boolean);
}

/** 读取 JSON 列（兼容已解析的数组/对象与字符串） */
export function readStoredDefinition(raw: unknown): StoredFlowDefinition {
  if (typeof raw === 'string') {
    try {
      return JSON.parse(raw) as StoredFlowDefinition;
    } catch {
      return { version: 1, nodes: [], edges: [] };
    }
  }
  return (raw ?? { version: 1, nodes: [], edges: [] }) as StoredFlowDefinition;
}

export function findStartNode<T extends { type: string }>(definition: { nodes: T[] }): T | undefined {
  return definition.nodes.find((node) => node.type === 'start');
}

export function findNode<T extends { id: string }>(
  definition: { nodes: T[] },
  nodeId: string | null | undefined,
): T | undefined {
  if (!nodeId) {
    return undefined;
  }
  return definition.nodes.find((node) => node.id === nodeId);
}

/** 是否退回线（旧版连线类型为 return；仅旧快照兼容） */
export function isReturnEdge(edge: FlowEdge | LegacyFlowEdge): boolean {
  return (edge as LegacyFlowEdge).type === 'return';
}

/** 节点上的退回线目标节点（旧版；按定义中连线顺序，仅返回存在的节点） */
export function returnTargetsOf(definition: LegacyFlowDefinition, nodeId: string): StoredFlowNode[] {
  const result: StoredFlowNode[] = [];
  for (const edge of definition.edges) {
    if (edge.sourceNodeId !== nodeId || !isReturnEdge(edge)) {
      continue;
    }
    const target = findNode(definition, edge.targetNodeId);
    if (target) {
      result.push(target);
    }
  }
  return result;
}

/**
 * 上一审批节点（旧版）：沿普通连线逆向广度优先，最近的更早审批节点；
 * 没有更早审批节点（如第一个审批节点）时返回 undefined。
 */
export function previousApprovalNode(definition: LegacyFlowDefinition, nodeId: string): FlowApprovalNode | undefined {
  const normalEdges = definition.edges.filter((edge) => !isReturnEdge(edge));
  const visited = new Set<string>([nodeId]);
  let frontier: string[] = [nodeId];
  while (frontier.length > 0) {
    const nextFrontier: string[] = [];
    for (const currentId of frontier) {
      const incoming = normalEdges.filter((edge) => edge.targetNodeId === currentId);
      for (const edge of incoming) {
        if (visited.has(edge.sourceNodeId)) {
          continue;
        }
        visited.add(edge.sourceNodeId);
        const node = findNode(definition, edge.sourceNodeId);
        if (node && node.type === 'approval') {
          return node;
        }
        nextFrontier.push(edge.sourceNodeId);
      }
    }
    frontier = nextFrontier;
  }
  return undefined;
}

/**
 * 审批节点多人审批方式的运行时求值：从已保存定义 / 实例快照读取，
 * 兼容旧版别名 any（或签）/ all（会签）与缺省值（or 或签）。
 */
export function multiModeOf(node: FlowApprovalNode): MultiMode {
  const raw = (node as { multiMode?: unknown }).multiMode;
  return raw === 'and' || raw === 'all' ? 'and' : 'or';
}

/**
 * 审批节点是否启用审批备注的运行时求值：从已保存定义 / 实例快照读取，
 * 缺字段（旧定义、在途旧快照）一律视为关。
 */
export function commentEnabledOf(node: FlowApprovalNode): boolean {
  return (node as { commentEnabled?: unknown }).commentEnabled === true;
}

/**
 * 审批出线按钮是否启用审批备注：优先读按钮级开关（v3 新口径）；
 * 在途实例快照缺按钮级字段时回退节点级旧字段，保证旧快照继续按原语义走完。
 */
export function commentEnabledOfButton(button: FlowEdgeButton | undefined, node: FlowApprovalNode): boolean {
  if (button && typeof button.commentEnabled === 'boolean') {
    return button.commentEnabled;
  }
  return commentEnabledOf(node);
}

/** 审批节点上的指定成员审批人 id 列表（审批人解析后的快照审批节点为 user 类型；兼容旧版 users 快照） */
export function approverUserIdsOf(node: FlowApprovalNode): number[] {
  const approver = node.approver as { type?: string; userIds?: number[] };
  if (approver.type !== 'user' && approver.type !== 'users') {
    return [];
  }
  return Array.isArray(approver.userIds) ? [...approver.userIds] : [];
}

/** 抄送节点上的指定成员抄送人 id 列表（旧版快照；兼容旧版 users 快照） */
export function ccRecipientUserIdsOf(node: FlowCcNode): number[] {
  const recipients = node.recipients as { type?: string; userIds?: number[] };
  if (recipients.type !== 'user' && recipients.type !== 'users') {
    return [];
  }
  return Array.isArray(recipients.userIds) ? [...recipients.userIds] : [];
}

/**
 * v3 活动路径（按已记录路由回放，栈语义）：
 * 从开始节点出发依次回放每条路由的目标节点——目标已在路径中时回退（截断）到该节点（回到更早节点重新审批），
 * 否则追加（继续前进）；指向开始节点的终止路由（退回发起人）不改变路径。
 */
export function activeNodePathOf(definition: FlowDefinition, routes: Array<{ targetNodeId: string }>): string[] {
  const start = findStartNode(definition);
  if (!start) {
    return [];
  }
  const nodeIds = new Set(definition.nodes.map((node) => node.id));
  let stack: string[] = [start.id];
  for (const route of routes) {
    const targetId = route.targetNodeId;
    if (!nodeIds.has(targetId) || targetId === start.id) {
      continue;
    }
    const index = stack.indexOf(targetId);
    if (index >= 0) {
      stack = stack.slice(0, index + 1);
    } else {
      stack.push(targetId);
    }
  }
  return stack;
}

export { isPlainObject };
