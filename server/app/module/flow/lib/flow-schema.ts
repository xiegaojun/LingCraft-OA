import { ApiError } from '../../../lib/api_response.ts';
import {
  isFilterOperator,
  isListOperator,
  isValuelessOperator,
  normalizeValueByOperator,
  operatorsForFieldType,
  type FilterOperator,
} from '../../../lib/condition_value.ts';
import { isElementIconName } from '../../../lib/element-icons.ts';
import type { FormField } from '../../form/lib/schema.ts';

/**
 * 流程定义 JSON DSL（ADR-0004：自有 JSON DSL + 自研审批引擎）。
 *
 * - 节点类型：start（开始）/ approval（审批）/ cc（抄送）/ condition（条件分支）/ end（结束）；
 *   开始、审批与抄送节点各有且仅有一条出线；条件分支节点有多条出线（至少一条带条件的出线 + 恰好一条默认分支）；
 * - 连线：普通连线只有起止节点；条件分支节点的出线可携带结构化条件（condition：字段 + 运算符 + 值，AND/OR 分组），
 *   无条件的出线即默认分支；条件求值不命中任何条件出线时走默认分支；
 * - 审批人配置为可辨识联合类型（ApproverConfig）：指定成员 user / 指定角色 role /
 *   发起人部门负责人 deptLeader / 发起人自选 initiatorSelect（后三者在提交时解析为具体用户）；
 * - 审批节点多人审批方式 multiMode：or 或签（任一同意即通过并取消其余待办，默认）/ and 会签（全部同意才通过）；
 *   兼容旧版输入别名 any → or、all → and 与审批人类型别名 users → user（旧定义规范化后统一为规范值）；
 * - 抄送节点（#16）：recipients 为可辨识联合类型（指定成员 user / 指定角色 role），流程到达抄送节点时为
 *   收件人生成抄送记录并自动继续流转（不阻塞）；角色在提交时解析为该角色下所有启用用户。
 * 退回线（边上的 return 类型）在 #15 扩展。
 */
export type FlowNodeType = 'start' | 'approval' | 'cc' | 'condition' | 'end';

/** 条件逻辑分组：and（全部规则命中）/ or（任一规则命中） */
export type ConditionLogic = 'and' | 'or';

/** 结构化条件规则：字段 + 运算符 + 值（运算符与视图筛选共用 15 种白名单运算符） */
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

/** 审批人配置（可辨识联合：指定成员 / 指定角色 / 发起人部门负责人 / 发起人自选） */
export type ApproverConfig =
  | { type: 'user'; userIds: number[] }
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

/** 抄送人配置（可辨识联合：指定成员 / 指定角色） */
export type CcConfig = { type: 'user'; userIds: number[] } | { type: 'role'; roleIds: number[] };

/** 抄送节点：流程到达时为抄送人（角色按启用用户解析）生成抄送记录并自动继续流转（不阻塞） */
export interface FlowCcNode extends FlowNodeBase {
  type: 'cc';
  /** 抄送人配置（提交时解析后的实例快照为 user 类型） */
  recipients: CcConfig;
}

export interface FlowApprovalNode extends FlowNodeBase {
  type: 'approval';
  /** 审批人配置（审批人解析后的实例快照为 user 类型） */
  approver: ApproverConfig;
  /** 多人审批方式：or 或签（默认）/ and 会签 */
  multiMode: MultiMode;
}

/** 条件分支节点：出线携带条件（见 FlowEdge.condition），至少一条条件出线 + 恰好一条默认分支 */
export interface FlowConditionNode extends FlowNodeBase {
  type: 'condition';
}

export interface FlowEndNode extends FlowNodeBase {
  type: 'end';
}

export type FlowNode = FlowStartNode | FlowApprovalNode | FlowCcNode | FlowConditionNode | FlowEndNode;

/**
 * 出线绑定的按钮配置（按钮化分支，票 #36）：
 * - buttonId 引用全局按钮目录（sys_button）中的按钮定义；为空时普通出线使用默认标准按钮「同意」、
 *   退回线使用默认标准按钮「驳回」；
 * - label / icon 为本地改名/图标覆盖（null 表示使用目录按钮名称/图标；icon 为空串表示无图标）；
 * - visible 为本地显隐（缺省显示）；隐藏的按钮运行时不下发/不显示。
 */
export interface FlowEdgeButton {
  buttonId: number | null;
  label: string | null;
  icon: string | null;
  visible: boolean;
}

/** 连线（普通连线 / 退回线；条件仅可挂在条件分支节点的普通出线上；审批节点出线与退回线可绑定按钮） */
export interface FlowEdge {
  id: string;
  sourceNodeId: string;
  targetNodeId: string;
  /** 条件分支出线的结构化条件；缺省表示默认分支（仅条件分支节点的出线可携带） */
  condition?: FlowCondition;
  /** 连线类型：缺省为普通连线（normal）；'return' 表示退回线（从审批节点指向更早节点，不参与正向流转与环路校验） */
  type?: 'return';
  /** 出线/退回线绑定的按钮配置（仅审批节点出线与退回线可携带；缺省使用默认按钮） */
  button?: FlowEdgeButton;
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

function positiveIntList(raw: unknown, prefix: string, label: string): number[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new ApiError(400, `${prefix}的${label}不能为空`);
  }
  const ids: number[] = [];
  for (const item of raw) {
    const id = typeof item === 'number' ? item : Number(item);
    if (typeof item !== 'number' || !Number.isInteger(id) || id <= 0) {
      throw new ApiError(400, `${prefix}的${label} ID 不合法：${String(item)}`);
    }
    if (!ids.includes(id)) {
      ids.push(id);
    }
  }
  return ids;
}

/** 审批人配置规范化：指定成员（user；兼容旧版 users）/ 指定角色 / 发起人部门负责人 / 发起人自选 */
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
    case 'deptLeader':
      return { type: 'deptLeader' };
    case 'initiatorSelect':
      return { type: 'initiatorSelect' };
    default:
      throw new ApiError(400, `审批节点「${nodeName}」的审批人类型不合法：${String(type)}`);
  }
}

/** 抄送人配置规范化：指定成员（user；兼容旧版 users）/ 指定角色 */
function normalizeCcRecipients(raw: unknown, nodeName: string): CcConfig {
  const prefix = `抄送节点「${nodeName}」`;
  if (!isPlainObject(raw)) {
    throw new ApiError(400, `抄送节点「${nodeName}」缺少抄送人配置`);
  }
  const type = raw.type;
  switch (type) {
    case 'user':
    case 'users':
      return { type: 'user', userIds: positiveIntList(raw.userIds, prefix, '抄送人') };
    case 'role':
      return { type: 'role', roleIds: positiveIntList(raw.roleIds, prefix, '抄送角色') };
    default:
      throw new ApiError(400, `抄送节点「${nodeName}」的抄送人类型不合法：${String(type)}`);
  }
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
  if (type !== 'start' && type !== 'approval' && type !== 'cc' && type !== 'condition' && type !== 'end') {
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
  if (type === 'cc') {
    return {
      id,
      type,
      name,
      x,
      y,
      recipients: normalizeCcRecipients(raw.recipients, name),
    };
  }
  return { id, type, name, x, y };
}

/** 规范化条件分支出线上的结构化条件（fields 提供时校验字段存在、运算符与字段类型匹配并规范化值） */
function normalizeCondition(raw: unknown, edgeId: string, fields?: FormField[]): FlowCondition {
  const prefix = `条件分支连线「${edgeId}」`;
  if (!isPlainObject(raw)) {
    throw new ApiError(400, `${prefix}的条件格式错误`);
  }
  const rawLogic = raw.logic === undefined || raw.logic === null || raw.logic === '' ? 'and' : raw.logic;
  if (rawLogic !== 'and' && rawLogic !== 'or') {
    throw new ApiError(400, `${prefix}的条件逻辑不合法：${String(raw.logic)}`);
  }
  if (!Array.isArray(raw.rules) || raw.rules.length === 0) {
    throw new ApiError(400, `${prefix}的条件规则不能为空`);
  }
  const fieldMap = fields ? new Map(fields.map((field) => [field.name, field])) : null;
  const rules: FlowConditionRule[] = raw.rules.map((item, index) => {
    if (!isPlainObject(item)) {
      throw new ApiError(400, `${prefix}的第 ${index + 1} 条条件规则格式错误`);
    }
    const fieldName = typeof item.field === 'string' ? item.field.trim() : '';
    if (!fieldName) {
      throw new ApiError(400, `${prefix}的第 ${index + 1} 条条件规则缺少字段`);
    }
    const operator = item.operator;
    if (!isFilterOperator(operator)) {
      throw new ApiError(400, `${prefix}的运算符不合法：${String(operator ?? '')}`);
    }
    const op = operator;
    if (fieldMap) {
      const field = fieldMap.get(fieldName);
      if (!field) {
        throw new ApiError(400, `${prefix}的字段「${fieldName}」不存在于绑定表单中`);
      }
      if (!operatorsForFieldType(field.type).includes(op)) {
        throw new ApiError(400, `字段「${field.label}」不支持运算符「${op}」`);
      }
      return { field: fieldName, operator: op, value: normalizeValueByOperator(field, op, item.value, '条件值') };
    }
    // 未提供字段元数据（如读取已保存定义做运行前规范化）：仅校验结构，保留已规范化的值
    if (isValuelessOperator(op)) {
      return { field: fieldName, operator: op, value: null };
    }
    if (isListOperator(op)) {
      if (!Array.isArray(item.value) || item.value.length === 0) {
        throw new ApiError(400, `${prefix}的第 ${index + 1} 条条件规则比较值不合法`);
      }
      return { field: fieldName, operator: op, value: item.value };
    }
    if (item.value === undefined || item.value === null || item.value === '') {
      throw new ApiError(400, `${prefix}的第 ${index + 1} 条条件规则缺少比较值`);
    }
    return { field: fieldName, operator: op, value: item.value };
  });
  return { logic: rawLogic, rules };
}

interface RawFlowEdge {
  id: string;
  sourceNodeId: string;
  targetNodeId: string;
  /** 原始条件入参（undefined / null 表示默认分支） */
  rawCondition: unknown;
  /** 原始按钮配置入参（undefined / null 表示未配置按钮） */
  rawButton: unknown;
  /** 连线类型：undefined / 'normal' 为普通连线，'return' 为退回线 */
  isReturn: boolean;
}

/** 规范化连线按钮配置：缺省返回 null；校验 buttonId/label/icon/visible 字段类型与图标名 */
function normalizeEdgeButton(raw: unknown, edgeId: string): FlowEdgeButton | null {
  if (raw === undefined || raw === null) {
    return null;
  }
  if (!isPlainObject(raw)) {
    throw new ApiError(400, `连线「${edgeId}」的按钮配置格式错误`);
  }
  let buttonId: number | null = null;
  const rawButtonId = raw.buttonId;
  if (rawButtonId !== undefined && rawButtonId !== null && rawButtonId !== '') {
    const id = typeof rawButtonId === 'number' ? rawButtonId : Number(rawButtonId);
    if (!Number.isInteger(id) || id <= 0) {
      throw new ApiError(400, `连线「${edgeId}」的按钮 ID 不合法：${String(rawButtonId)}`);
    }
    buttonId = id;
  }
  let label: string | null = null;
  const rawLabel = raw.label;
  if (rawLabel !== undefined && rawLabel !== null) {
    if (typeof rawLabel !== 'string') {
      throw new ApiError(400, `连线「${edgeId}」的按钮名称格式错误`);
    }
    const trimmed = rawLabel.trim();
    if (trimmed.length > MAX_NAME_LENGTH) {
      throw new ApiError(400, `连线「${edgeId}」的按钮名称不能超过 ${MAX_NAME_LENGTH} 个字符`);
    }
    label = trimmed === '' ? null : trimmed;
  }
  let icon: string | null = null;
  const rawIcon = raw.icon;
  if (rawIcon !== undefined && rawIcon !== null) {
    if (typeof rawIcon !== 'string') {
      throw new ApiError(400, `连线「${edgeId}」的按钮图标格式错误`);
    }
    const trimmedIcon = rawIcon.trim();
    if (trimmedIcon.length > MAX_NAME_LENGTH) {
      throw new ApiError(400, `连线「${edgeId}」的按钮图标不能超过 ${MAX_NAME_LENGTH} 个字符`);
    }
    if (trimmedIcon !== '' && !isElementIconName(trimmedIcon)) {
      throw new ApiError(400, `连线「${edgeId}」的按钮图标不合法：${trimmedIcon}`);
    }
    icon = trimmedIcon;
  }
  let visible = true;
  if (raw.visible !== undefined && raw.visible !== null) {
    if (typeof raw.visible !== 'boolean') {
      throw new ApiError(400, `连线「${edgeId}」的按钮显隐必须是布尔值`);
    }
    visible = raw.visible;
  }
  return { buttonId, label, icon, visible };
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
    if (rawType !== undefined && rawType !== null && rawType !== 'normal' && rawType !== 'return') {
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
      rawCondition: item.condition,
      rawButton: item.button,
      isReturn: rawType === 'return',
    });
  }
  return edges;
}

/**
 * 规范化并校验流程定义（纯结构校验 + 可选表单字段校验，不查库）：
 * - 节点：ID 唯一、类型合法（start/approval/cc/condition/end）、名称必填、坐标合法；
 *   审批节点含审批人配置与多人审批方式（缺省 or 或签）；抄送节点含抄送人配置（指定成员 / 指定角色）；
 * - 连线：ID 唯一、起止节点存在、不得自环/重复；仅条件分支节点的出线可携带结构化条件；
 * - 图：开始/结束各 1 个，至少 1 个审批节点；开始、审批与抄送节点各有且仅有一条出线，结束节点无出线；
 *   条件分支节点至少 1 条带条件的出线 + 恰好 1 条默认分支（无条件的出线）；
 *   全部节点从开始节点可达，且流程无环路（保证任意记录求值路由唯一确定并可终止）；
 * - fields 提供（保存时传入绑定表单字段）时校验条件字段存在、运算符与字段类型匹配并规范化条件值。
 */
export function normalizeFlowDefinition(raw: unknown, fields?: FormField[]): FlowDefinition {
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

  // 退回线：不能配置条件；其余连线的条件只允许出现在条件分支节点的出线上
  const hasConditionInput = (value: unknown): boolean => value !== undefined && value !== null;
  const edges: FlowEdge[] = rawEdges.map((edge) => {
    const source = nodeById.get(edge.sourceNodeId)!;
    if (edge.isReturn) {
      if (hasConditionInput(edge.rawCondition)) {
        throw new ApiError(400, `退回线「${edge.id}」不能配置条件`);
      }
      const returnButton = normalizeEdgeButton(edge.rawButton, edge.id);
      return {
        id: edge.id,
        sourceNodeId: edge.sourceNodeId,
        targetNodeId: edge.targetNodeId,
        type: 'return' as const,
        ...(returnButton ? { button: returnButton } : {}),
      };
    }
    const button = normalizeEdgeButton(edge.rawButton, edge.id);
    if (button && source.type !== 'approval') {
      throw new ApiError(400, `连线「${edge.id}」仅审批节点的出线与退回线可以绑定按钮`);
    }
    if (source.type !== 'condition') {
      if (hasConditionInput(edge.rawCondition)) {
        throw new ApiError(400, `连线「${edge.id}」仅条件分支节点的出线可以配置条件`);
      }
      return {
        id: edge.id,
        sourceNodeId: edge.sourceNodeId,
        targetNodeId: edge.targetNodeId,
        ...(button ? { button } : {}),
      };
    }
    if (!hasConditionInput(edge.rawCondition)) {
      return {
        id: edge.id,
        sourceNodeId: edge.sourceNodeId,
        targetNodeId: edge.targetNodeId,
        ...(button ? { button } : {}),
      };
    }
    return {
      id: edge.id,
      sourceNodeId: edge.sourceNodeId,
      targetNodeId: edge.targetNodeId,
      condition: normalizeCondition(edge.rawCondition, edge.id, fields),
      ...(button ? { button } : {}),
    };
  });

  // 退回线校验：只能从审批节点出发，指向更早的审批节点或开始节点（目标沿普通连线可到达起点）
  const normalEdges = edges.filter((edge) => !isReturnEdge(edge));
  const returnEdges = edges.filter(isReturnEdge);
  const normalOutgoing = new Map<string, FlowEdge[]>();
  const normalIncoming = new Map<string, FlowEdge[]>();
  for (const edge of normalEdges) {
    normalOutgoing.set(edge.sourceNodeId, [...(normalOutgoing.get(edge.sourceNodeId) ?? []), edge]);
    normalIncoming.set(edge.targetNodeId, [...(normalIncoming.get(edge.targetNodeId) ?? []), edge]);
  }
  const canReachViaNormal = (fromNodeId: string, toNodeId: string): boolean => {
    const visited = new Set<string>([fromNodeId]);
    const queue: string[] = [fromNodeId];
    while (queue.length > 0) {
      const currentId = queue.shift()!;
      if (currentId === toNodeId) {
        return true;
      }
      for (const edge of normalOutgoing.get(currentId) ?? []) {
        if (!visited.has(edge.targetNodeId)) {
          visited.add(edge.targetNodeId);
          queue.push(edge.targetNodeId);
        }
      }
    }
    return false;
  };
  for (const edge of returnEdges) {
    const source = nodeById.get(edge.sourceNodeId)!;
    const target = nodeById.get(edge.targetNodeId)!;
    if (source.type !== 'approval') {
      throw new ApiError(400, `退回线「${edge.id}」只能从审批节点出发`);
    }
    if (target.type !== 'start' && target.type !== 'approval') {
      throw new ApiError(400, `退回线「${edge.id}」的目标只能是更早的审批节点或开始节点`);
    }
    if (!canReachViaNormal(target.id, source.id)) {
      throw new ApiError(400, `退回线「${edge.id}」的目标节点「${target.name}」不是更早的节点`);
    }
  }

  // 正向图结构约束仅统计普通连线（退回线不占用出线、不计入入线与环路）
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
  const conditions = nodes.filter((node) => node.type === 'condition');
  const ccNodes = nodes.filter((node) => node.type === 'cc');

  const start = starts[0];
  const end = ends[0];
  if ((normalIncoming.get(start.id) ?? []).length > 0) {
    throw new ApiError(400, '开始节点不能有入线');
  }
  if ((normalOutgoing.get(end.id) ?? []).length > 0) {
    throw new ApiError(400, '结束节点不能有出线');
  }
  if ((normalOutgoing.get(start.id) ?? []).length !== 1) {
    throw new ApiError(400, '开始节点必须有且仅有一条出线');
  }
  for (const node of approvals) {
    const outs = normalOutgoing.get(node.id) ?? [];
    if (outs.length === 0) {
      throw new ApiError(400, `审批节点「${node.name}」至少需要一条出线`);
    }
    // 多条普通出线为人工分支（待办显示按钮组）：每条出线必须绑定按钮目录中的按钮
    if (outs.length > 1) {
      for (const edge of outs) {
        if (!edge.button || edge.button.buttonId === null) {
          throw new ApiError(400, `审批节点「${node.name}」有多条出线时必须为每条出线绑定按钮目录中的按钮`);
        }
      }
    }
  }
  for (const node of ccNodes) {
    if ((normalOutgoing.get(node.id) ?? []).length !== 1) {
      throw new ApiError(400, `抄送节点「${node.name}」必须有且仅有一条出线`);
    }
  }
  for (const node of conditions) {
    const outs = normalOutgoing.get(node.id) ?? [];
    if (outs.length === 0) {
      throw new ApiError(400, `条件分支节点「${node.name}」至少需要一条出线`);
    }
    const conditionals = outs.filter((edge) => edge.condition);
    const defaults = outs.filter((edge) => !edge.condition);
    if (conditionals.length === 0) {
      throw new ApiError(400, `条件分支节点「${node.name}」至少需要一条带条件的出线`);
    }
    if (defaults.length === 0) {
      throw new ApiError(400, `条件分支节点「${node.name}」必须有一个默认分支（无条件的出线）`);
    }
    if (defaults.length > 1) {
      throw new ApiError(400, `条件分支节点「${node.name}」只能有一个默认分支（当前 ${defaults.length} 个）`);
    }
  }

  // 可达性：从开始节点沿全部普通出线广度优先遍历
  const reachable = new Set<string>([start.id]);
  const queue: string[] = [start.id];
  while (queue.length > 0) {
    const currentId = queue.shift()!;
    for (const edge of normalOutgoing.get(currentId) ?? []) {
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

  // 无环校验（深度优先三色标记）：仅沿普通连线，避免退回线被误判为环路
  const visitState = new Map<string, 1 | 2>();
  const stack: string[] = [];
  const visit = (nodeId: string): void => {
    visitState.set(nodeId, 1);
    stack.push(nodeId);
    for (const edge of normalOutgoing.get(nodeId) ?? []) {
      const state = visitState.get(edge.targetNodeId);
      if (state === 1) {
        const cycleIds = [...stack.slice(stack.indexOf(edge.targetNodeId)), edge.targetNodeId];
        const cycleNames = cycleIds.map((id) => nodeById.get(id)?.name ?? id);
        throw new ApiError(400, `流程存在环路：${cycleNames.join(' → ')}`);
      }
      if (!state) {
        visit(edge.targetNodeId);
      }
    }
    stack.pop();
    visitState.set(nodeId, 2);
  };
  visit(start.id);

  return { version: 1, nodes, edges };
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
 * 单条规则求值（15 种运算符）：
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

/** 结构化条件求值：按 logic（and/or）组合各规则；记录值为业务记录字段值（列名 → 值） */
export function evaluateCondition(condition: FlowCondition, recordValues: Record<string, unknown>): boolean {
  const results = condition.rules.map((rule) => evaluateRule(rule, recordValues[rule.field]));
  return condition.logic === 'or' ? results.some(Boolean) : results.every(Boolean);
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

export function findNode(definition: FlowDefinition, nodeId: string | null | undefined): FlowNode | undefined {
  if (!nodeId) {
    return undefined;
  }
  return definition.nodes.find((node) => node.id === nodeId);
}

/** 是否退回线（连线类型为 return） */
export function isReturnEdge(edge: FlowEdge): boolean {
  return edge.type === 'return';
}

/** 节点上的退回线目标节点（按定义中连线顺序；仅返回存在的节点） */
export function returnTargetsOf(definition: FlowDefinition, nodeId: string): FlowNode[] {
  const result: FlowNode[] = [];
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
 * 上一审批节点：沿普通连线逆向广度优先，最近的更早审批节点；
 * 没有更早审批节点（如第一个审批节点）时返回 undefined。
 */
export function previousApprovalNode(definition: FlowDefinition, nodeId: string): FlowApprovalNode | undefined {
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

/** 审批节点上的指定成员审批人 id 列表（审批人解析后的快照审批节点为 user 类型；兼容旧版 users 快照） */
export function approverUserIdsOf(node: FlowApprovalNode): number[] {
  const approver = node.approver as { type?: string; userIds?: number[] };
  if (approver.type !== 'user' && approver.type !== 'users') {
    return [];
  }
  return Array.isArray(approver.userIds) ? [...approver.userIds] : [];
}

/** 抄送节点上的指定成员抄送人 id 列表（解析后的快照抄送节点为 user 类型；兼容旧版 users 快照） */
export function ccRecipientUserIdsOf(node: FlowCcNode): number[] {
  const recipients = node.recipients as { type?: string; userIds?: number[] };
  if (recipients.type !== 'user' && recipients.type !== 'users') {
    return [];
  }
  return Array.isArray(recipients.userIds) ? [...recipients.userIds] : [];
}

export { isPlainObject };
