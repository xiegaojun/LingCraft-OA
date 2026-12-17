import { ApiError } from '../../../lib/api_response.ts';

/**
 * 流程定义 JSON DSL（ADR-0004：自有 JSON DSL + 自研审批引擎）。
 *
 * - 节点类型：start（开始）/ approval（审批）/ end（结束），每种各一个；#13 为线性流转
 *   （开始与审批节点各有且仅有一条出线），后续票在此基础上扩展条件分支（多条出线 + 条件）、
 *   退回线（边上的 return 类型）、抄送节点、或签/会签等；
 * - 审批人配置为可辨识联合类型（ApproverConfig）：指定成员 users / 指定角色 role /
 *   发起人部门负责人 deptLeader / 发起人自选 initiatorSelect（后三者在提交时解析为具体用户）。
 */
export const FLOW_NODE_TYPES = ['start', 'approval', 'end'] as const;
export type FlowNodeType = (typeof FLOW_NODE_TYPES)[number];

export const APPROVER_TYPES = ['users', 'role', 'deptLeader', 'initiatorSelect'] as const;
export type ApproverType = (typeof APPROVER_TYPES)[number];

/** 多人审批方式：any = 或签（任一审批人同意即通过）；all = 会签（全部审批人同意才通过，默认） */
export const MULTI_MODES = ['any', 'all'] as const;
export type MultiMode = (typeof MULTI_MODES)[number];

/** 审批人配置（可辨识联合：指定成员 / 指定角色 / 发起人部门负责人 / 发起人自选） */
export type ApproverConfig =
  | { type: 'users'; userIds: number[] }
  | { type: 'role'; roleIds: number[] }
  | { type: 'deptLeader' }
  | { type: 'initiatorSelect' };

export interface FlowNodeBase {
  id: string;
  type: FlowNodeType;
  name: string;
  x: number;
  y: number;
}

export interface FlowStartNode extends FlowNodeBase {
  type: 'start';
}

export interface FlowApprovalNode extends FlowNodeBase {
  type: 'approval';
  /** 审批人配置（审批人解析后的实例快照为 users 类型） */
  approver: ApproverConfig;
  /** 多人审批方式：any 或签 / all 会签（默认 all） */
  multiMode: MultiMode;
}

export interface FlowEndNode extends FlowNodeBase {
  type: 'end';
}

export type FlowNode = FlowStartNode | FlowApprovalNode | FlowEndNode;

/** 连线（#15 退回线将在边上增加类型字段，默认 normal） */
export interface FlowEdge {
  id: string;
  sourceNodeId: string;
  targetNodeId: string;
}

export interface FlowDefinition {
  version: 1;
  nodes: FlowNode[];
  edges: FlowEdge[];
}

const MAX_NAME_LENGTH = 64;
const MAX_NODE_ID_LENGTH = 64;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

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

function positiveIntList(raw: unknown, nodeName: string, label: string): number[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new ApiError(400, `审批节点「${nodeName}」的${label}不能为空`);
  }
  const ids: number[] = [];
  for (const item of raw) {
    const id = typeof item === 'number' ? item : Number(item);
    if (typeof item !== 'number' || !Number.isInteger(id) || id <= 0) {
      throw new ApiError(400, `审批节点「${nodeName}」的${label} ID 不合法：${String(item)}`);
    }
    if (!ids.includes(id)) {
      ids.push(id);
    }
  }
  return ids;
}

/** 审批人配置规范化：指定成员 / 指定角色 / 发起人部门负责人 / 发起人自选 */
function normalizeApprover(raw: unknown, nodeName: string): ApproverConfig {
  if (!isPlainObject(raw)) {
    throw new ApiError(400, `审批节点「${nodeName}」缺少审批人配置`);
  }
  const type = raw.type;
  switch (type) {
    case 'users':
      return { type: 'users', userIds: positiveIntList(raw.userIds, nodeName, '审批人') };
    case 'role':
      return { type: 'role', roleIds: positiveIntList(raw.roleIds, nodeName, '审批角色') };
    case 'deptLeader':
      return { type: 'deptLeader' };
    case 'initiatorSelect':
      return { type: 'initiatorSelect' };
    default:
      throw new ApiError(400, `审批节点「${nodeName}」的审批人类型不合法：${String(type)}`);
  }
}

function normalizeMultiMode(raw: unknown, nodeName: string): MultiMode {
  if (raw === undefined || raw === null || raw === '') {
    return 'all';
  }
  if (raw === 'any' || raw === 'all') {
    return raw;
  }
  throw new ApiError(400, `审批节点「${nodeName}」的多人审批方式不合法：${String(raw)}`);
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
    };
  }
  return { id, type, name, x, y };
}

function normalizeEdges(raw: unknown): FlowEdge[] {
  if (!Array.isArray(raw)) {
    throw new ApiError(400, '流程定义格式错误：缺少连线列表');
  }
  const edges: FlowEdge[] = [];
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
    const pair = `${sourceNodeId} → ${targetNodeId}`;
    if (seenPairs.has(pair)) {
      throw new ApiError(400, `存在重复连线：${pair}`);
    }
    seenPairs.add(pair);
    edges.push({ id, sourceNodeId, targetNodeId });
  }
  return edges;
}

/**
 * 规范化并校验流程定义（纯结构校验，不查库）：
 * - 节点：ID 唯一、类型合法、名称必填、坐标合法，审批节点含审批人配置（仅 users）；
 * - 连线：ID 唯一、起止节点存在、不得自环/重复、开始节点无入线、结束节点无出线；
 * - 图：开始/结束各 1 个，至少 1 个审批节点，开始与审批节点各有且仅有一条出线，全部节点从开始可达。
 * 以上约束保证 #13 的流程为一条「开始 → 审批… → 结束」的线性链。
 */
export function normalizeFlowDefinition(raw: unknown): FlowDefinition {
  if (!isPlainObject(raw)) {
    throw new ApiError(400, '流程定义格式错误：缺少流程定义');
  }
  if (!Array.isArray(raw.nodes)) {
    throw new ApiError(400, '流程定义格式错误：缺少节点列表');
  }
  if (!Array.isArray(raw.edges)) {
    throw new ApiError(400, '流程定义格式错误：缺少连线列表');
  }
  const seenNodeIds = new Set<string>();
  const nodes = raw.nodes.map((item) => normalizeNode(item, seenNodeIds));
  const edges = normalizeEdges(raw.edges);

  const nodeById = new Map(nodes.map((node) => [node.id, node]));
  const incoming = new Map<string, FlowEdge[]>();
  const outgoing = new Map<string, FlowEdge[]>();
  for (const edge of edges) {
    if (!nodeById.has(edge.sourceNodeId)) {
      throw new ApiError(400, `连线「${edge.id}」的起点节点不存在：${edge.sourceNodeId}`);
    }
    if (!nodeById.has(edge.targetNodeId)) {
      throw new ApiError(400, `连线「${edge.id}」的终点节点不存在：${edge.targetNodeId}`);
    }
    outgoing.set(edge.sourceNodeId, [...(outgoing.get(edge.sourceNodeId) ?? []), edge]);
    incoming.set(edge.targetNodeId, [...(incoming.get(edge.targetNodeId) ?? []), edge]);
  }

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
  if ((incoming.get(start.id) ?? []).length > 0) {
    throw new ApiError(400, '开始节点不能有入线');
  }
  if ((outgoing.get(end.id) ?? []).length > 0) {
    throw new ApiError(400, '结束节点不能有出线');
  }
  if ((outgoing.get(start.id) ?? []).length !== 1) {
    throw new ApiError(400, '开始节点必须有且仅有一条出线');
  }
  for (const node of approvals) {
    if ((outgoing.get(node.id) ?? []).length !== 1) {
      throw new ApiError(400, `审批节点「${node.name}」必须有且仅有一条出线`);
    }
  }

  // 可达性：从开始节点沿唯一出线遍历
  const reachable = new Set<string>([start.id]);
  let current: FlowNode | undefined = start;
  while (current && current.type !== 'end') {
    const next = outgoing.get(current.id)?.[0];
    if (!next || reachable.has(next.targetNodeId)) {
      break;
    }
    reachable.add(next.targetNodeId);
    current = nodeById.get(next.targetNodeId);
  }
  const unreachable = nodes.filter((node) => !reachable.has(node.id));
  if (unreachable.length > 0) {
    throw new ApiError(400, `存在从开始节点不可达的节点：${unreachable.map((node) => node.name).join('、')}`);
  }

  return { version: 1, nodes, edges };
}

/** 读取 JSON 列（兼容已解析的数组/对象与字符串） */
export function readStoredDefinition(raw: unknown): FlowDefinition {
  if (typeof raw === 'string') {
    try {
      return JSON.parse(raw) as FlowDefinition;
    } catch {
      return { version: 1, nodes: [], edges: [] };
    }
  }
  return (raw ?? { version: 1, nodes: [], edges: [] }) as FlowDefinition;
}

export function findStartNode(definition: FlowDefinition): FlowStartNode | undefined {
  return definition.nodes.find((node): node is FlowStartNode => node.type === 'start');
}

export function findEndNode(definition: FlowDefinition): FlowEndNode | undefined {
  return definition.nodes.find((node): node is FlowEndNode => node.type === 'end');
}

export function findNode(definition: FlowDefinition, nodeId: string | null | undefined): FlowNode | undefined {
  if (!nodeId) {
    return undefined;
  }
  return definition.nodes.find((node) => node.id === nodeId);
}

/** 节点的唯一出线目标节点（#13 线性流转；无出线时为 undefined） */
export function nextNodeOf(definition: FlowDefinition, nodeId: string | null | undefined): FlowNode | undefined {
  if (!nodeId) {
    return undefined;
  }
  const edge = definition.edges.find((item) => item.sourceNodeId === nodeId);
  return edge ? findNode(definition, edge.targetNodeId) : undefined;
}

/** 从开始节点到结束节点的线性节点顺序（用于流程详情进度展示） */
export function orderedNodes(definition: FlowDefinition): FlowNode[] {
  const result: FlowNode[] = [];
  const visited = new Set<string>();
  let current: FlowNode | undefined = findStartNode(definition);
  while (current && !visited.has(current.id)) {
    visited.add(current.id);
    result.push(current);
    if (current.type === 'end') {
      break;
    }
    current = nextNodeOf(definition, current.id);
  }
  return result;
}

/** 审批节点上的指定成员审批人 id 列表（审批人解析后的快照审批节点为 users 类型） */
export function approverUserIdsOf(node: FlowApprovalNode): number[] {
  return node.approver.type === 'users' ? [...node.approver.userIds] : [];
}

export { isPlainObject };
