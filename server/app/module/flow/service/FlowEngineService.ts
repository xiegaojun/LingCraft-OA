import { AccessLevel, Inject, SingletonProto } from 'egg';
import { ApiError } from '../../../lib/api_response.ts';
import { paginate, type ListPage, type ListQuery } from '../../../lib/list_query.ts';
import { rawQuery, rawQueryRows } from '../../../lib/raw_query.ts';
import {
  DEFAULT_TABLE_SORT_FIELD,
  DEFAULT_TABLE_SORT_ORDER,
  parseSortFieldParam,
  parseSortOrderParam,
  type TableSortInput,
} from '../../../lib/table_sort.ts';
import { isSuperAdmin, SysUser } from '../../auth/model/SysUser.ts';
import { SysDept } from '../../dept/model/SysDept.ts';
import { SysDeptLeader } from '../../dept/model/SysDeptLeader.ts';
import { SysUserDept } from '../../dept/model/SysUserDept.ts';
import { deriveRecordTitle } from '../../form/lib/record-title.ts';
import { quoteIdentifier, type FormField } from '../../form/lib/schema.ts';
import { formatDateTime } from '../../form/lib/time.ts';
import { FormDef } from '../../form/model/FormDef.ts';
import { FormRecordService, type FormRecordItem } from '../../form/service/FormRecordService.ts';
import { FormService } from '../../form/service/FormService.ts';
import { SysRole } from '../../role/model/SysRole.ts';
import { SysButton } from '../../button/model/SysButton.ts';
import { SysUserRole } from '../../role/model/SysUserRole.ts';
import { SysMenu } from '../../menu/model/SysMenu.ts';
import { menuButtonCode } from '../../perm/service/button_grants.ts';
import { PermissionService } from '../../perm/service/PermissionService.ts';
import { ViewDef } from '../../view/model/ViewDef.ts';
import { FlowDefService } from './FlowDefService.ts';
import {
  FLOW_DSL_VERSION,
  activeNodePathOf,
  approverUserIdsOf,
  ccRecipientUserIdsOf,
  commentEnabledOf,
  commentEnabledOfButton,
  evaluateCondition,
  findNode,
  findStartNode,
  isPlainObject,
  isReturnEdge,
  isV3FlowDefinition,
  multiModeOf,
  normalizeFlowDefinition,
  previousApprovalNode,
  readStoredDefinition,
  returnTargetsOf,
  type CcConfig,
  type FlowApprovalNode,
  type FlowCcNode,
  type FlowDefinition,
  type FlowEdge,
  type FlowEndNode,
  type FlowNode,
  type LegacyFlowDefinition,
  type LegacyFlowEdge,
  type StoredFlowDefinition,
  type StoredFlowNode,
} from '../lib/flow-schema.ts';
import { FlowApprovalRecord } from '../model/FlowApprovalRecord.ts';
import { FlowCcRecord } from '../model/FlowCcRecord.ts';
import { FlowDef } from '../model/FlowDef.ts';
import { FlowInstance, type FlowInstanceStatus } from '../model/FlowInstance.ts';
import { FlowRoute } from '../model/FlowRoute.ts';
import { FlowTask } from '../model/FlowTask.ts';

/** 视为「节点本轮已有处理」的审批动作：同意 / 驳回 / 转交（会签部分同意、退回、转交均算已有人处理） */
const PROCESSING_ACTIONS: readonly string[] = ['approve', 'reject', 'transfer'];

function isProcessingAction(action: string): boolean {
  return PROCESSING_ACTIONS.includes(action);
}

/** 实例轮次上下文：任务 / 记录 / 路由与按节点 + 轮次推导后的轮次映射（撤回截止判断与轮次写入复用） */
interface InstanceRoundContext {
  records: FlowApprovalRecord[];
  taskRows: FlowTask[];
  routeRows: FlowRoute[];
  taskRounds: Map<number, number>;
  recordRounds: Map<number, number>;
}

/**
 * 轮次聚合排序回退偏移：无任务的轮次（如仅含撤回记录）按记录 id 排序时加该偏移，
 * 保证「有任务的轮次」始终排在同 id 区间的「仅记录轮次」之前（任务 id 与记录 id 独立自增）。
 */
const RECORD_ONLY_ROUND_ORDER_OFFSET = 100000;

export interface FlowInstanceItem {
  id: number;
  flowId: number;
  flowName: string;
  formId: number;
  formName: string;
  recordId: number;
  recordTitle: string;
  status: FlowInstanceStatus;
  currentNodeId: string | null;
  currentNodeName: string | null;
  initiatorId: number;
  initiatorName: string | null;
  startedAt: string | null;
  finishedAt: string | null;
}

/**
 * 流程动作能力（#105 约定，Spec #102）：服务端按当前登录用户计算该用户可执行的流程动作，
 * 前端仅按能力字段渲染按钮（不再硬编码「发起人 + 审批中」等判断），服务端执行动作时再次校验。
 * 约定为可扩展对象：后续任务级动作（#107 撤回审批、#108 撤回转交 / 退回转交人）在此追加任务 id 列表字段。
 */
export interface FlowActionCapabilities {
  /** 发起人撤回流程实例：仅发起人、实例审批中、且当前停留节点尚无任何处理记录（同意 / 驳回 / 转交）时为 true */
  withdrawInstance: boolean;
  /**
   * 当前用户可「撤回审批」的任务 id 列表：
   * - 会签进行中（#118）：实例审批中且停留在会签节点、本轮无驳回记录时，本轮由当前用户同意且仍为 approved 的
   *   本人任务 id（同轮回到待处理，不重置其他审批人、不新增轮次）；
   * - 节点已通过、下一节点无人处理（#107）：仅动作本人、实例审批中且流程已停留在下一审批节点、
   *   下一节点尚无任何处理记录（含会签部分同意）、且该通过动作是最近一次流转（通过类出线）时为该任务 id；
   * 「我发起的」列表项仅涉及发起人动作，恒为空数组。
   */
  withdrawApproveTaskIds: number[];
  /**
   * 可撤回转交的任务 id 列表（#108；任务为被转交人尚未处理的待办，由当前用户作为直接转交人转出）：
   * 仅流程详情（含记录流程详情）返回，无则为空数组；「我发起的」列表仅使用 withdrawInstance。
   */
  transferRevokeTaskIds?: number[];
  /**
   * 可退回转交人的任务 id 列表（#108；当前用户为被转交人且该转交待办尚未处理）：
   * 仅流程详情（含记录流程详情）返回，无则为空数组。
   */
  transferReturnTaskIds?: number[];
}

/** 流程中心「我发起的」条目：流程实例 + 当前用户（发起人）可执行的流程动作能力 */
export interface FlowStartedItem extends FlowInstanceItem {
  capabilities: FlowActionCapabilities;
}

/** 流程中心「我的待办」条目 */
export interface FlowTodoItem {
  taskId: number;
  instanceId: number;
  flowId: number;
  flowName: string;
  formId: number;
  formName: string;
  recordId: number;
  recordTitle: string;
  nodeId: string;
  nodeName: string;
  initiatorId: number;
  initiatorName: string | null;
  startedAt: string | null;
}

/** 流程中心「我的已办」条目 */
export interface FlowDoneItem {
  taskId: number;
  instanceId: number;
  flowId: number;
  flowName: string;
  formId: number;
  formName: string;
  recordId: number;
  recordTitle: string;
  nodeId: string;
  nodeName: string;
  action: string;
  comment: string | null;
  operatorId: number;
  completedAt: string | null;
}

/** 流程中心「抄送我的」条目（流程到达抄送节点时为抄送人生成的抄送记录） */
export interface FlowCcItem {
  id: number;
  instanceId: number;
  flowId: number;
  flowName: string;
  formId: number;
  formName: string;
  recordId: number;
  recordTitle: string;
  nodeId: string;
  nodeName: string;
  initiatorId: number;
  initiatorName: string | null;
  startedAt: string | null;
  createdAt: string | null;
}

/** 工作台「草稿」条目：当前用户创建、所属表单绑定流程且 flow_status = none 的业务记录 */
export interface FlowDraftItem {
  recordId: number;
  formId: number;
  formName: string;
  recordTitle: string;
  createdAt: string | null;
  updatedAt: string | null;
  /** 继续保存草稿可用的入口菜单 id（写记录 X-Menu-Id）：优先用户可访问的表单菜单，其次具备编辑按钮权限的视图菜单 */
  permissionMenuId: number | null;
  /** 提交审批可用的入口菜单 id（submit 按钮权限校验）：优先用户可访问的表单菜单，其次具备 submit 按钮权限的视图菜单 */
  submitMenuId: number | null;
}

/** 流程详情中的审批历史条目（驳回记录 targetNode*、转交记录 targetUser*） */
export interface FlowHistoryItem {
  id: number;
  nodeId: string;
  nodeName: string;
  /** 所属节点的到达轮次（旧记录无轮次时由服务端推导） */
  round: number;
  operatorId: number;
  operatorName: string | null;
  action: string;
  comment: string | null;
  targetNodeId: string | null;
  targetNodeName: string | null;
  targetUserId: number | null;
  targetUserName: string | null;
  /** 所点审批/退回按钮（按钮目录 buttonId、权限码与名称快照；旧记录为 null） */
  buttonId: number | null;
  buttonCode: string | null;
  buttonLabel: string | null;
  createdAt: string | null;
}

/** 流程详情中的任务条目（多人审批：谁同意 / 谁驳回 / 谁转交 / 谁待办 / 谁被取消） */
export interface FlowTaskItem {
  id: number;
  nodeId: string;
  nodeName: string;
  /** 所属节点的到达轮次（旧任务无轮次时由服务端推导） */
  round: number;
  assigneeId: number;
  assigneeName: string | null;
  status: 'pending' | 'approved' | 'rejected' | 'transferred' | 'cancelled';
  comment: string | null;
  completedAt: string | null;
}

/** 轮次聚合中的成员任务（该轮某位审批人的待办及处理结果） */
export interface FlowRoundMember {
  taskId: number;
  assigneeId: number;
  assigneeName: string | null;
  status: 'pending' | 'approved' | 'rejected' | 'transferred' | 'cancelled';
  comment: string | null;
  completedAt: string | null;
}

/** 轮次聚合中的动作记录（审批历史） */
export interface FlowRoundRecord {
  id: number;
  operatorId: number;
  operatorName: string | null;
  action: string;
  comment: string | null;
  targetNodeId: string | null;
  targetNodeName: string | null;
  targetUserId: number | null;
  targetUserName: string | null;
  buttonLabel: string | null;
  createdAt: string | null;
}

/**
 * 后端聚合的轮次视图：同一审批节点在实例内每被到达一次为一轮（按节点 + 轮次）。
 * 含轮次号、节点名与审批方式、该轮人员任务状态与时间、该轮动作记录、是否流程回退及目标节点、结束时间
 * （进行中的当前轮 endedAt 为 null；旧实例无 round 时按路由与任务顺序回放推导）。
 */
export interface FlowRoundItem {
  nodeId: string;
  nodeName: string;
  round: number;
  multiMode: 'or' | 'and' | null;
  members: FlowRoundMember[];
  records: FlowRoundRecord[];
  isReturn: boolean;
  targetNodeId: string | null;
  targetNodeName: string | null;
  startedAt: string | null;
  endedAt: string | null;
}

/** 当前节点驳回时可选的目标节点（更早的审批节点或开始节点；默认目标排在最前） */
export interface FlowRejectTarget {
  nodeId: string;
  nodeName: string;
}

/** 流程详情中的进度节点：done 已完成 / current 当前审批中 / pending 未开始 */
export interface FlowProgressItem {
  nodeId: string;
  nodeName: string;
  nodeType: string;
  status: 'done' | 'current' | 'pending';
  /** 审批节点的多人审批方式（or 或签 / and 会签）；非审批节点为 null */
  multiMode: 'or' | 'and' | null;
}

/**
 * 审批记录步骤条的节点预览（#90）：按主路径节点给出出线分支数与未来节点审批人预解析（只读、不阻塞流转）。
 * 预解析按流程定义（当前已发布定义优先，缺失时回退实例快照）；解析失败只给说明文案，绝不抛错。
 */
export interface FlowNodePreview {
  nodeId: string;
  /** 该节点出线条数（>1 即多分支，界面标注「按审批结果流转」；只预览主路径） */
  outEdgeCount: number;
  /** 主路径下一节点（该节点第一条出线的目标） */
  nextNodeId: string | null;
  nextNodeName: string | null;
  /** 审批人来源类型（指定成员 / 角色 / 指定组织 / 发起人部门负责人 / 发起人自选）；非审批节点与已完成节点为 null */
  approverSource: 'user' | 'role' | 'dept' | 'deptLeader' | 'initiatorSelect' | null;
  /** 来源名称（角色名或部门名；其余来源为空数组） */
  sourceNames: string[];
  /** 预解析出的审批人名单（未来节点；无法解析时为空数组） */
  approvers: Array<{ userId: number; name: string }>;
  /** 无法预解析时的说明（如「提交时指定」）；可解析为 null */
  unresolvedReason: string | null;
}

/** 待办详情中的审批按钮（v3：审批节点出线快照——名称/图标/目标；旧版在途实例：按钮目录绑定按钮） */
export interface FlowActionButton {
  edgeId: string;
  targetNodeId: string;
  targetNodeName: string;
  /** 目标节点类型：approval（重新/继续审批）/ end（通过完成）/ start（退回发起人） */
  targetNodeType: string;
  buttonId: number | null;
  code: string | null;
  /** 按钮名称（v3 连线按钮名称；旧版为解析后的按钮名称） */
  name: string;
  label: string;
  icon: string;
  visible: boolean;
  /** 该按钮是否启用审批备注（v3 出线按钮级开关；旧版在途快照回退节点级开关） */
  commentEnabled: boolean;
}

/** 待办详情中的退回按钮（退回线绑定的按钮；无退回线时为默认「驳回」按钮，edgeId 为 null） */
export interface FlowRejectButton {
  edgeId: string | null;
  targetNodeId: string;
  targetNodeName: string;
  buttonId: number | null;
  code: string;
  label: string;
  icon: string;
  visible: boolean;
}

/** 流程详情：实例信息 + 业务记录（只读）+ 表单字段元数据 + 进度 + 审批历史 + 任务处理状态 + 驳回目标 + 按钮组 */
export interface FlowDetail {
  instance: FlowInstanceItem;
  record: FormRecordItem | null;
  fields: FormField[];
  progress: FlowProgressItem[];
  history: FlowHistoryItem[];
  tasks: FlowTaskItem[];
  /** 按节点 + 轮次聚合的轮次视图（按进入时间升序；进行中的当前轮 endedAt 为 null） */
  rounds: FlowRoundItem[];
  /** 实例审批中时当前节点的驳回目标（默认目标在前；无退回线时仅有上一审批节点或开始节点） */
  rejectTargets: FlowRejectTarget[];
  /** 实例审批中时当前审批节点的审批按钮组（多条出线人工分支各绑定按钮；单出线未配置为默认「同意」） */
  actionButtons: FlowActionButton[];
  /** 实例审批中时当前审批节点的退回按钮组（退回线各绑定按钮；无退回线为默认「驳回」） */
  rejectButtons: FlowRejectButton[];
  /**
   * 当前审批动作是否启用审批备注（默认关）：
   * v3 为当前节点审批按钮中任一按钮启用备注（点击具体按钮时以其自身 commentEnabled 为准；
   * 转交等非出线动作沿用此聚合值）；旧版为节点级 commentEnabled；
   * 无当前审批节点或旧定义/在途旧快照缺字段时为 false。
   */
  commentEnabled: boolean;
  /** 审批记录步骤条用的节点预览（主路径分支数 + 未来节点审批人预解析；旧版在途实例为空数组） */
  nodePreviews: FlowNodePreview[];
  /** 当前登录用户可执行的流程动作能力（发起人撤回等；服务端按当前用户计算，前端据此渲染按钮） */
  capabilities: FlowActionCapabilities;
}

const MAX_COMMENT_LENGTH = 500;
const MAX_RECORD_TITLE_LENGTH = 255;

/** 页签内搜索关键字规范化：去除首尾空白并转小写（空串表示不过滤） */
function normalizeKeyword(raw: string | undefined): string {
  return typeof raw === 'string' ? raw.trim().toLowerCase() : '';
}

/** 关键字匹配：任一文本字段（标题 / 流程名称 / 节点名称等；空值忽略）忽略大小写包含关键字 */
function matchesKeyword(keyword: string, values: Array<string | null | undefined>): boolean {
  if (!keyword) {
    return true;
  }
  return values.some((value) => typeof value === 'string' && value.toLowerCase().includes(keyword));
}

/** 工作台列表排序取值（标量：数字 / 字符串 / 日期时间文本；空值最低，与 SQL NULL 排序语义一致） */
type FlowCenterSortValue = string | number | null | undefined;

function sortableTimestamp(value: unknown): number | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.getTime();
  }
  const parsed = Date.parse(String(value));
  return Number.isFinite(parsed) ? parsed : null;
}

function compareFlowCenterSortValues(a: FlowCenterSortValue, b: FlowCenterSortValue): number {
  if (a === b) return 0;
  if (a === null || a === undefined) return -1;
  if (b === null || b === undefined) return 1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  const left = String(a);
  const right = String(b);
  return left < right ? -1 : left > right ? 1 : 0;
}

/** 默认标准按钮（按钮目录缺失对应内置按钮时的兜底快照）；审批连线按钮未显式配 icon = 真无图标 */
const DEFAULT_APPROVE_BUTTON = { code: 'action:approve', label: '同意', icon: '' };
const DEFAULT_REJECT_BUTTON = { code: 'action:reject', label: '驳回', icon: '' };

interface ResolvedEdgeButton {
  buttonId: number | null;
  code: string;
  label: string;
  icon: string;
  visible: boolean;
}

function requirePositiveInt(raw: unknown, message: string): number {
  const value = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new ApiError(400, message);
  }
  return value;
}

function parseCommentInput(input: unknown): string | null {
  if (input === undefined || input === null) {
    return null;
  }
  if (!isPlainObject(input)) {
    throw new ApiError(400, '审批参数格式错误');
  }
  const raw = input.comment;
  if (raw === undefined || raw === null) {
    return null;
  }
  if (typeof raw !== 'string') {
    throw new ApiError(400, '审批备注格式错误');
  }
  const comment = raw.trim();
  if (comment === '') {
    return null;
  }
  if (comment.length > MAX_COMMENT_LENGTH) {
    throw new ApiError(400, `审批备注不能超过 ${MAX_COMMENT_LENGTH} 个字符`);
  }
  return comment;
}

/** 解析驳回目标节点 id：缺省 / 空串表示默认目标（上一审批节点，无则开始节点） */
function parseRejectTargetId(input: unknown): string | null {
  if (input === undefined || input === null) {
    return null;
  }
  if (!isPlainObject(input)) {
    throw new ApiError(400, '驳回参数格式错误');
  }
  const raw = input.targetNodeId;
  if (raw === undefined || raw === null) {
    return null;
  }
  if (typeof raw !== 'string') {
    throw new ApiError(400, '驳回目标格式错误');
  }
  const text = raw.trim();
  return text === '' ? null : text;
}

/** 解析审批/驳回请求中的按钮出线 edgeId：缺省 / 空串表示未指定按钮 */
function parseActionEdgeId(input: unknown, label: string): string | null {
  if (input === undefined || input === null) {
    return null;
  }
  if (!isPlainObject(input)) {
    throw new ApiError(400, `${label}参数格式错误`);
  }
  const raw = input.edgeId;
  if (raw === undefined || raw === null) {
    return null;
  }
  if (typeof raw !== 'string') {
    throw new ApiError(400, `${label}按钮参数格式错误`);
  }
  const text = raw.trim();
  return text === '' ? null : text;
}

/** 解析转交目标用户 id（必填正整数） */
function parseTransferTargetId(input: unknown): number {
  if (!isPlainObject(input)) {
    throw new ApiError(400, '转交参数格式错误');
  }
  const raw = input.targetUserId;
  const id = typeof raw === 'number' ? raw : Number(raw);
  if (raw === undefined || raw === null || raw === '' || !Number.isInteger(id) || id <= 0) {
    throw new ApiError(400, '请选择转交目标用户');
  }
  return id;
}

/** 解析提交时「发起人自选」节点选人结果：{ [nodeId]: userId[] } */
function parseApproverSelections(raw: unknown): Record<string, number[]> {
  if (raw === undefined || raw === null) {
    return {};
  }
  if (!isPlainObject(raw)) {
    throw new ApiError(400, '发起人自选审批人参数格式错误');
  }
  const result: Record<string, number[]> = {};
  for (const [nodeId, value] of Object.entries(raw)) {
    if (value === undefined || value === null) {
      result[nodeId] = [];
      continue;
    }
    if (!Array.isArray(value)) {
      throw new ApiError(400, '发起人自选审批人参数格式错误');
    }
    const ids: number[] = [];
    for (const item of value) {
      const id = typeof item === 'number' ? item : Number(item);
      if (typeof item !== 'number' || !Number.isInteger(id) || id <= 0) {
        throw new ApiError(400, `发起人自选审批人 ID 不合法：${String(item)}`);
      }
      if (!ids.includes(id)) {
        ids.push(id);
      }
    }
    result[nodeId] = ids;
  }
  return result;
}

/**
 * 审批引擎（ADR-0004：自研运行时）：
 * - 提交审批：校验按钮权限后创建流程实例（快照流程定义）与首个审批节点的待办任务，
 *   回写业务记录 flow_status = pending 与 flow_instance_id；
 * - 同意：仅任务处理人可处理且任务只能处理一次；沿连线流转到下一审批节点，
 *   到达结束节点时实例与记录变为 approved；同一节点多位审批人时全部同意才流转（#14 扩展或签/会签配置）；
 * - 驳回（#15）：默认退回上一审批节点；节点有退回线时可选退回线指向的任一更早节点（含开始节点）；
 *   退回审批节点：实例保持审批中、目标节点重新生成待办、审批历史保留；退回开始节点：实例与记录 rejected；
 * - 流程中心查询：我的待办 / 我的已办 / 我发起的 / 流程详情（业务数据只读 + 审批历史 + 进度 + 驳回目标）。
 * #15 转交（transferTask）、撤回（withdrawFlow）与重新提交（submitFlow 新建实例）亦在此扩展。
 */
@SingletonProto({ accessLevel: AccessLevel.PUBLIC })
export class FlowEngineService {
  @Inject()
  private readonly FlowDef: typeof FlowDef;

  @Inject()
  private readonly FlowInstance: typeof FlowInstance;

  @Inject()
  private readonly FlowTask: typeof FlowTask;

  @Inject()
  private readonly FlowApprovalRecord: typeof FlowApprovalRecord;

  @Inject()
  private readonly FlowCcRecord: typeof FlowCcRecord;

  @Inject()
  private readonly FlowRoute: typeof FlowRoute;

  @Inject()
  private readonly FormDef: typeof FormDef;

  @Inject()
  private readonly formService: FormService;

  @Inject()
  private readonly formRecordService: FormRecordService;

  @Inject()
  private readonly flowDefService: FlowDefService;

  @Inject()
  private readonly SysRole: typeof SysRole;

  @Inject()
  private readonly SysUserRole: typeof SysUserRole;

  @Inject()
  private readonly SysDept: typeof SysDept;

  @Inject()
  private readonly SysUserDept: typeof SysUserDept;

  @Inject()
  private readonly SysButton: typeof SysButton;

  @Inject()
  private readonly SysMenu: typeof SysMenu;

  @Inject()
  private readonly ViewDef: typeof ViewDef;

  @Inject()
  private readonly permissionService: PermissionService;

  /**
   * 提交审批：创建流程实例与首个审批节点的待办任务，记录回写 flow_status = pending 与 flow_instance_id。
   * 仅接受 v3 流程定义（旧定义拒绝并提示按新模型重新设计）；审批人解析（角色 / 部门负责人 / 发起人自选）
   * 与连线抄送解析均在提交时完成并写入实例快照（运行期间只读快照）。
   * 开始节点唯一出线指向的审批节点成为首个待办节点，沿该线的抄送配置同时生成抄送记录（不阻塞）。
   */
  async submitFlow(input: unknown, user: SysUser): Promise<{ instance: FlowInstanceItem }> {
    if (!isPlainObject(input)) {
      throw new ApiError(400, '提交审批参数格式错误');
    }
    const formId = requirePositiveInt(input.formId, '缺少表单 ID');
    const recordId = requirePositiveInt(input.recordId, '缺少记录 ID');
    const form = await this.FormDef.findOne({ id: formId });
    if (!form || form.isDeleted) {
      throw new ApiError(404, '表单不存在');
    }
    const meta = this.formService.toFormItem(form);
    // 记录不存在/已软删 → 404「记录不存在」
    const record = await this.formRecordService.getRecord(formId, recordId);
    if (record.flowStatus === 'pending') {
      throw new ApiError(400, '该记录正在审批中，不能重复提交');
    }

    const flow = await this.selectFlowForSubmit(formId, input.flowId);
    // 旧流程定义拒绝发起（提示按新模型重新设计）
    const definition = normalizeFlowDefinition(this.flowDefService.definitionOf(flow));
    // 提交时解析审批人与连线抄送：角色 / 部门负责人 / 发起人自选（含绑定表单字段）→ 具体用户，写入实例快照（运行期间只读快照）
    const resolvedDefinition = await this.resolveApproversForSubmit(
      definition,
      input.approverSelections,
      { fields: meta.fields, record },
      user,
    );
    const start = findStartNode(resolvedDefinition);
    if (!start) {
      throw new ApiError(400, '流程定义无效：缺少开始节点');
    }
    const startEdge = resolvedDefinition.edges.find((edge) => edge.sourceNodeId === start.id);
    if (!startEdge) {
      throw new ApiError(400, '流程定义无效：开始节点缺少出线');
    }
    const startTarget = findNode(resolvedDefinition, startEdge.targetNodeId);
    if (!startTarget || (startTarget.type !== 'approval' && startTarget.type !== 'end')) {
      throw new ApiError(400, '流程定义无效：开始节点的出线目标无效');
    }
    const immediateEnd = startTarget.type === 'end';
    const routes = [{ nodeId: start.id, edgeId: startEdge.id, targetNodeId: startTarget.id }];

    const title = deriveRecordTitle(meta.fields, record, recordId).slice(0, MAX_RECORD_TITLE_LENGTH);
    const now = new Date();
    // 原子占位：仅非审批中的记录可置为 pending，并发重复提交只有一个请求成功（其余按重复提交拒绝）
    const table = quoteIdentifier(meta.tableName);
    const claimed = await this.rawAffectedRows(
      `UPDATE ${table} SET \`flow_status\` = 'pending' ` +
        "WHERE `id` = ? AND `is_deleted` = 0 AND (`flow_status` IS NULL OR `flow_status` <> 'pending')",
      [recordId],
    );
    if (claimed !== 1) {
      throw new ApiError(400, '该记录正在审批中，不能重复提交');
    }
    try {
      const instance = await this.FlowInstance.create({
        flowId: Number(flow.id),
        flowName: flow.name,
        formId,
        formName: form.name,
        recordId,
        recordTitle: title,
        definition: resolvedDefinition,
        status: immediateEnd ? 'approved' : 'running',
        currentNodeId: immediateEnd ? null : startTarget.id,
        initiatorId: Number(user.id),
        startedAt: now,
        finishedAt: immediateEnd ? now : null,
      });
      const instanceId = Number(instance.id);
      await this.recordRoutes(instanceId, routes);
      if (startEdge.cc) {
        await this.createCcRecordsForEdge(instanceId, resolvedDefinition, startEdge);
      }
      if (startTarget.type === 'approval') {
        await this.createTasksForNode(instanceId, startTarget);
      }
      await this.writeRecordFlowState(meta.tableName, recordId, immediateEnd ? 'approved' : 'pending', instanceId);
      const created = await this.FlowInstance.findOne({ id: instanceId });
      return { instance: await this.toInstanceItem(created ?? instance) };
    } catch (error) {
      // 实例创建中途失败：恢复占位前的记录流程状态，避免记录停留在无实例的 pending
      await this.writeRecordFlowState(
        meta.tableName,
        recordId,
        record.flowStatus ?? 'none',
        record.flowInstanceId ?? null,
      ).catch(() => undefined);
      throw error;
    }
  }

  /**
   * 处理审批任务（点击审批按钮沿出线流转）：仅任务处理人可处理，已处理任务不可重复处理。
   * v3 实例按目标节点语义统一流转（见 transitionV3Task）；旧版在途实例按快照沿用旧语义（approveLegacyTask）。
   */
  async approveTask(rawTaskId: unknown, input: unknown, user: SysUser): Promise<{ instance: FlowInstanceItem }> {
    const task = await this.loadTaskForAction(rawTaskId, user);
    const instance = await this.loadRunningInstanceForTask(task);
    const definition = readStoredDefinition(instance.definition);
    if (isV3FlowDefinition(definition)) {
      return this.transitionV3Task(task, instance, definition, input, user, 'approve');
    }
    return this.approveLegacyTask(task, instance, definition, input, user);
  }

  /**
   * 驳回审批任务：v3 中驳回即指向更早审批节点或开始节点的普通出线按钮，与审批按钮同语义（按目标节点流转）；
   * 旧版在途实例保持原退回线 / 默认退回上一审批节点语义。
   */
  async rejectTask(rawTaskId: unknown, input: unknown, user: SysUser): Promise<{ instance: FlowInstanceItem }> {
    const task = await this.loadTaskForAction(rawTaskId, user);
    const instance = await this.loadRunningInstanceForTask(task);
    const definition = readStoredDefinition(instance.definition);
    if (isV3FlowDefinition(definition)) {
      return this.transitionV3Task(task, instance, definition, input, user, 'reject');
    }
    return this.rejectLegacyTask(task, instance, definition, input, user);
  }

  /**
   * v3 任务流转（审批按钮 / 驳回按钮统一按目标节点推进）：
   * - 目标结束节点：通过完成（实例与记录 approved）；
   * - 目标更早审批节点（已在当前活动路径上）：回到该节点重新审批（实例保持 running、目标节点重新生成待办、历史保留）；
   * - 目标开始节点：退回发起人（实例与记录 rejected，发起人可编辑并重新提交）；
   * - 目标其他审批节点：按多人审批方式（或签/会签）完成后进入该节点；
   * 所选出线若配置抄送，沿该线流转时为收件人生成抄送记录（不阻塞）。
   */
  private async transitionV3Task(
    task: FlowTask,
    instance: FlowInstance,
    definition: FlowDefinition,
    input: unknown,
    user: SysUser,
    endpoint: 'approve' | 'reject',
  ): Promise<{ instance: FlowInstanceItem }> {
    const taskId = Number(task.id);
    const requestedEdgeId = parseActionEdgeId(input, endpoint === 'reject' ? '驳回' : '审批');
    const requestedTargetId = endpoint === 'reject' ? parseRejectTargetId(input) : null;
    const comment = parseCommentInput(input);
    const instanceId = Number(instance.id);
    const node = findNode(definition, task.nodeId);
    if (!node || node.type !== 'approval') {
      throw new ApiError(400, '审批任务节点无效');
    }
    const chosenEdge = this.resolveV3Edge(definition, node, requestedEdgeId, requestedTargetId);
    const button = chosenEdge.button ?? { name: '同意', icon: null };
    const target = findNode(definition, chosenEdge.targetNodeId);
    if (!target) {
      throw new ApiError(400, '流程定义无效：连线终点节点不存在');
    }
    // 当前活动路径（按已记录路由回放）：目标为开始节点或位于当前节点之前的审批节点即退回语义
    const routeRows = (await this.FlowRoute.find({ instanceId })).sort((a, b) => Number(a.id) - Number(b.id));
    const activePath = activeNodePathOf(
      definition,
      routeRows.map((route) => ({ targetNodeId: route.targetNodeId })),
    );
    const currentIndex = activePath.indexOf(node.id);
    const targetIndex = target.type === 'approval' ? activePath.indexOf(target.id) : -1;
    const outcome: 'approve' | 'reject' =
      target.type === 'start' || (targetIndex >= 0 && currentIndex >= 0 && targetIndex < currentIndex)
        ? 'reject'
        : 'approve';

    const now = new Date();
    // 原子认领待办：并发重复请求只有一个成功，其余按已处理 / 已取消 / 已失效拒绝
    const taskStatus = outcome === 'reject' ? 'rejected' : 'approved';
    if (!(await this.claimTask(task, taskStatus, comment, now))) {
      await this.diagnoseClaimFailure(task);
    }
    await this.FlowApprovalRecord.create({
      instanceId,
      nodeId: task.nodeId,
      nodeName: task.nodeName,
      taskId,
      round: this.persistedRoundOf(task),
      operatorId: Number(user.id),
      action: outcome,
      comment,
      targetNodeId: outcome === 'reject' ? target.id : null,
      targetNodeName: outcome === 'reject' ? target.name : null,
      targetUserId: null,
      buttonId: null,
      buttonCode: null,
      buttonLabel: button.name,
    });

    // 退回类按钮立即完成当前节点并取消同节点其余待办；通过类按钮按多人审批方式（or 任一同意即完成；and 全部同意才完成）
    const multiMode = multiModeOf(node);
    const nodeTasks = await this.FlowTask.find({ instanceId, nodeId: task.nodeId });
    if (outcome === 'reject' || multiMode === 'or') {
      for (const sibling of nodeTasks) {
        if (Number(sibling.id) !== taskId && sibling.status === 'pending') {
          await this.FlowTask.update(
            { id: sibling.id, status: 'pending' },
            { status: 'cancelled', comment: null, completedAt: now },
          );
        }
      }
    } else if (nodeTasks.some((item) => item.status === 'pending')) {
      const stillRunning = await this.FlowInstance.findOne({ id: instanceId });
      return { instance: await this.toInstanceItem(stillRunning ?? instance) };
    }

    const nextNodeId = target.type === 'approval' ? target.id : null;
    const terminalStatus = target.type === 'end' ? 'approved' : target.type === 'start' ? 'rejected' : null;
    // 原子推进实例（CAS：仅 running 且仍停留在该节点时获胜）：并发重复请求只有一个能推进节点，避免重复建待办 / 重复抄送
    const won = await this.advanceInstance(instanceId, task.nodeId, nextNodeId, terminalStatus ?? 'approved', now);
    if (won) {
      await this.recordRoutes(instanceId, [{ nodeId: node.id, edgeId: chosenEdge.id, targetNodeId: target.id }]);
      await this.createCcRecordsForEdge(instanceId, definition, chosenEdge);
      if (target.type === 'approval') {
        await this.createTasksForNode(instanceId, target);
      } else {
        const form = await this.FormDef.findOne({ id: Number(instance.formId) });
        if (form) {
          await this.writeRecordFlowState(
            form.tableName,
            Number(instance.recordId),
            target.type === 'end' ? 'approved' : 'rejected',
            instanceId,
          );
        }
      }
    }
    const refreshed = await this.FlowInstance.findOne({ id: instanceId });
    return { instance: await this.toInstanceItem(refreshed ?? instance) };
  }

  /** 解析 v3 审批节点所点出线：edgeId 优先；驳回可只给 targetNodeId（须匹配本节点某条出线）；单出线可省略 */
  private resolveV3Edge(
    definition: FlowDefinition,
    node: FlowApprovalNode,
    requestedEdgeId: string | null,
    requestedTargetId: string | null,
  ): FlowEdge {
    const outgoing = definition.edges.filter((edge) => edge.sourceNodeId === node.id);
    if (outgoing.length === 0) {
      throw new ApiError(400, '流程定义无效：审批节点缺少出线');
    }
    if (requestedEdgeId !== null) {
      const edge = outgoing.find((item) => item.id === requestedEdgeId);
      if (!edge) {
        throw new ApiError(400, '审批按钮不合法：所选按钮不对应本节点的出线');
      }
      if (requestedTargetId !== null && requestedTargetId !== edge.targetNodeId) {
        throw new ApiError(400, '驳回目标与所选审批按钮不一致');
      }
      return edge;
    }
    if (requestedTargetId !== null) {
      const edge = outgoing.find((item) => item.targetNodeId === requestedTargetId);
      if (!edge) {
        throw new ApiError(400, `驳回目标不合法：节点「${requestedTargetId}」不是本节点的出线目标`);
      }
      return edge;
    }
    if (outgoing.length > 1) {
      throw new ApiError(400, '该审批节点配置了多个审批按钮，请选择要执行的按钮');
    }
    return outgoing[0];
  }

  /** 旧版（DSL v1 快照）同意处理：多条出线必须在 edgeId 指定；条件分支按记录值路由；抄送节点自动继续；按钮取旧按钮目录 */
  private async approveLegacyTask(
    task: FlowTask,
    instance: FlowInstance,
    definition: LegacyFlowDefinition,
    input: unknown,
    user: SysUser,
  ): Promise<{ instance: FlowInstanceItem }> {
    const taskId = Number(task.id);
    const requestedEdgeId = parseActionEdgeId(input, '审批');
    const comment = parseCommentInput(input);

    const node = findNode(definition, task.nodeId);
    if (!node || node.type !== 'approval') {
      throw new ApiError(400, '审批任务节点无效');
    }
    // 解析所点审批按钮对应的出线（多条普通出线为人工分支，必须指定；单出线缺省走唯一出线）
    const catalog = await this.SysButton.find().order('sort', 'asc').order('id', 'asc');
    const chosenEdge = this.resolveApproveEdge(definition, task.nodeId, requestedEdgeId);
    const clickedButton = this.resolveEdgeButton(chosenEdge, catalog, DEFAULT_APPROVE_BUTTON);

    const now = new Date();
    // 原子认领待办：并发重复请求只有一个成功，其余按已处理 / 已取消 / 已失效拒绝
    if (!(await this.claimTask(task, 'approved', comment, now))) {
      await this.diagnoseClaimFailure(task);
    }
    await this.FlowApprovalRecord.create({
      instanceId: Number(instance.id),
      nodeId: task.nodeId,
      nodeName: task.nodeName,
      taskId,
      round: this.persistedRoundOf(task),
      operatorId: Number(user.id),
      action: 'approve',
      comment,
      buttonId: clickedButton.buttonId,
      buttonCode: clickedButton.code,
      buttonLabel: clickedButton.label,
    });

    // 多人审批方式：或签（or）任一同意即完成节点并取消其余待办；会签（and）全部同意才完成节点
    const multiMode = multiModeOf(node);
    const instanceId = Number(instance.id);
    const nodeTasks = await this.FlowTask.find({ instanceId, nodeId: task.nodeId });
    if (multiMode === 'or') {
      for (const sibling of nodeTasks) {
        if (Number(sibling.id) !== taskId && sibling.status === 'pending') {
          await this.FlowTask.update(
            { id: sibling.id, status: 'pending' },
            { status: 'cancelled', comment: null, completedAt: now },
          );
        }
      }
    } else if (nodeTasks.some((item) => item.status === 'pending')) {
      const stillRunning = await this.FlowInstance.findOne({ id: instanceId });
      return { instance: await this.toInstanceItem(stillRunning ?? instance) };
    }

    // 节点完成：沿连线流转（条件分支按业务记录当前字段值求值路由，无命中走默认分支；经过抄送节点时生成抄送记录并继续）
    const currentRecord = await this.formRecordService.getRecord(Number(instance.formId), Number(instance.recordId));
    const { next, routes, ccNodes } = this.resolveNextNode(
      definition,
      task.nodeId,
      currentRecord as Record<string, unknown>,
      chosenEdge.id,
    );
    // 人工分支（多条普通出线）记录所走审批出线，供进度沿实际路径展示
    const approvalOutCount = definition.edges.filter(
      (edge) => edge.sourceNodeId === task.nodeId && !isReturnEdge(edge),
    ).length;
    const allRoutes =
      approvalOutCount > 1
        ? [{ nodeId: task.nodeId, edgeId: chosenEdge.id, targetNodeId: chosenEdge.targetNodeId }, ...routes]
        : routes;
    // 原子推进实例（CAS：仅 running 且仍停留在该节点时获胜）：并发重复请求只有一个能推进节点，避免重复建待办 / 重复抄送
    const won = await this.advanceInstance(
      instanceId,
      task.nodeId,
      next.type === 'end' ? null : next.id,
      'approved',
      now,
    );
    if (won) {
      await this.recordRoutes(instanceId, allRoutes);
      await this.createCcRecordsForNodes(instanceId, ccNodes);
      if (next.type === 'end') {
        const form = await this.FormDef.findOne({ id: Number(instance.formId) });
        if (form) {
          await this.writeRecordFlowState(form.tableName, Number(instance.recordId), 'approved', instanceId);
        }
      } else {
        await this.createTasksForNode(instanceId, next);
      }
    }
    const refreshed = await this.FlowInstance.findOne({ id: instanceId });
    return { instance: await this.toInstanceItem(refreshed ?? instance) };
  }

  /**
   * 旧版（DSL v1 快照）驳回：默认退回上一审批节点（无上一审批节点时为开始节点）；
   * 节点有退回线时只能退回退回线指向的更早节点；退回审批节点实例保持 running 并重新生成待办，退回开始节点实例与记录 rejected。
   */
  private async rejectLegacyTask(
    task: FlowTask,
    instance: FlowInstance,
    definition: LegacyFlowDefinition,
    input: unknown,
    user: SysUser,
  ): Promise<{ instance: FlowInstanceItem }> {
    const taskId = Number(task.id);
    const requestedTargetId = parseRejectTargetId(input);
    const requestedEdgeId = parseActionEdgeId(input, '驳回');
    const comment = parseCommentInput(input);

    const node = findNode(definition, task.nodeId);
    if (!node || node.type !== 'approval') {
      throw new ApiError(400, '审批任务节点无效');
    }
    const catalog = await this.SysButton.find().order('sort', 'asc').order('id', 'asc');
    let target: StoredFlowNode;
    let rejectEdge: LegacyFlowEdge | null;
    if (requestedEdgeId !== null) {
      // 退回按钮：必须指向本审批节点出发的退回线，退回到该退回线目标
      const edge = definition.edges.find(
        (item) => item.id === requestedEdgeId && item.sourceNodeId === node.id && isReturnEdge(item),
      );
      if (!edge) {
        throw new ApiError(400, '退回按钮不合法：所选退回按钮不对应本节点的退回线');
      }
      if (requestedTargetId !== null && requestedTargetId !== edge.targetNodeId) {
        throw new ApiError(400, '驳回目标与所选退回按钮不一致');
      }
      const edgeTarget = findNode(definition, edge.targetNodeId);
      if (!edgeTarget || (edgeTarget.type !== 'start' && edgeTarget.type !== 'approval')) {
        throw new ApiError(400, '驳回目标不合法：只能退回更早的审批节点或开始节点');
      }
      target = edgeTarget;
      rejectEdge = edge;
    } else {
      target = this.resolveRejectTarget(definition, node.id, requestedTargetId);
      if (target.type !== 'start' && target.type !== 'approval') {
        throw new ApiError(400, '驳回目标不合法：只能退回更早的审批节点或开始节点');
      }
      rejectEdge =
        definition.edges.find(
          (item) => item.sourceNodeId === node.id && isReturnEdge(item) && item.targetNodeId === target.id,
        ) ?? null;
    }
    const clickedButton = this.resolveEdgeButton(rejectEdge, catalog, DEFAULT_REJECT_BUTTON);

    const now = new Date();
    // 原子认领待办：并发重复驳回只有一个成功，其余按已处理 / 已取消 / 已失效拒绝
    if (!(await this.claimTask(task, 'rejected', comment, now))) {
      await this.diagnoseClaimFailure(task);
    }
    const instanceId = Number(instance.id);
    // 驳回即该节点处理结束：同节点其余待办（会签 / 或签）一并取消
    const nodeTasks = await this.FlowTask.find({ instanceId, nodeId: task.nodeId });
    for (const sibling of nodeTasks) {
      if (Number(sibling.id) !== taskId && sibling.status === 'pending') {
        await this.FlowTask.update(
          { id: sibling.id, status: 'pending' },
          { status: 'cancelled', comment: null, completedAt: now },
        );
      }
    }
    await this.FlowApprovalRecord.create({
      instanceId,
      nodeId: task.nodeId,
      nodeName: task.nodeName,
      taskId,
      round: this.persistedRoundOf(task),
      operatorId: Number(user.id),
      action: 'reject',
      comment,
      targetNodeId: target.id,
      targetNodeName: target.name,
      targetUserId: null,
      buttonId: clickedButton.buttonId,
      buttonCode: clickedButton.code,
      buttonLabel: clickedButton.label,
    });

    // 原子推进实例（CAS：仅 running 且仍停留在该节点时获胜）：并发请求只有一个能完成退回流转
    const won = await this.advanceInstance(
      instanceId,
      task.nodeId,
      target.type === 'start' ? null : target.id,
      'rejected',
      now,
    );
    if (won) {
      if (target.type === 'start') {
        const form = await this.FormDef.findOne({ id: Number(instance.formId) });
        if (form) {
          await this.writeRecordFlowState(form.tableName, Number(instance.recordId), 'rejected', instanceId);
        }
      } else {
        await this.createTasksForNode(instanceId, target);
      }
    }
    const refreshed = await this.FlowInstance.findOne({ id: instanceId });
    return { instance: await this.toInstanceItem(refreshed ?? instance) };
  }

  /**
   * 转交：当前待办处理人把任务转给另一启用用户。
   * 原任务标记 transferred 并记入审批历史（记录转交目标用户）；目标用户收到同节点的新待办任务；
   * 仅任务处理人可转交，目标须为启用用户且不能是自己、不能已是该节点的审批人。
   */
  async transferTask(rawTaskId: unknown, input: unknown, user: SysUser): Promise<{ instance: FlowInstanceItem }> {
    const task = await this.loadTaskForAction(rawTaskId, user);
    const taskId = Number(task.id);
    const targetUserId = parseTransferTargetId(input);
    const comment = parseCommentInput(input);
    const instance = await this.loadRunningInstanceForTask(task);
    if (targetUserId === Number(user.id)) {
      throw new ApiError(400, '不能转交给自己');
    }
    const targetUser = await SysUser.findOne({ id: targetUserId });
    if (!targetUser || targetUser.isDeleted || targetUser.status !== 'enabled') {
      throw new ApiError(400, '转交目标用户不存在或已停用');
    }
    const nodeTasks = await this.FlowTask.find({ instanceId: Number(instance.id), nodeId: task.nodeId });
    const alreadyApprover = nodeTasks.some(
      (item) => Number(item.assigneeId) === targetUserId && (item.status === 'pending' || item.status === 'approved'),
    );
    if (alreadyApprover) {
      throw new ApiError(400, '目标用户已是该节点的审批人，不能转交');
    }

    const now = new Date();
    // 原子认领待办：并发重复转交只有一个成功，避免重复生成目标用户待办
    if (!(await this.claimTask(task, 'transferred', comment, now))) {
      await this.diagnoseClaimFailure(task);
    }
    await this.FlowApprovalRecord.create({
      instanceId: Number(instance.id),
      nodeId: task.nodeId,
      nodeName: task.nodeName,
      taskId,
      round: this.persistedRoundOf(task),
      operatorId: Number(user.id),
      action: 'transfer',
      comment,
      targetNodeId: null,
      targetNodeName: null,
      targetUserId: Number(targetUser.id),
    });
    await this.FlowTask.create({
      instanceId: Number(instance.id),
      nodeId: task.nodeId,
      nodeName: task.nodeName,
      assigneeId: Number(targetUser.id),
      status: 'pending',
      // 同轮内转交不增轮次：新待办沿用原任务轮次
      round: this.persistedRoundOf(task),
      comment: null,
      completedAt: null,
    });
    const refreshed = await this.FlowInstance.findOne({ id: Number(instance.id) });
    return { instance: await this.toInstanceItem(refreshed ?? instance) };
  }

  /**
   * 撤回审批（#107，Spec #102 / ADR-0024；#118 增补会签进行中撤回）：审批人收回本人刚点的「通过」动作。
   * 分两个分支：
   * - 会签进行中（#118）：实例仍停留在任务所在会签节点、任务属于当前最大轮次、本轮无驳回记录、存在本人同意记录时，
   *   本人任务在同一轮由 approved 原子改回 pending（不重置其他已通过审批人、不新增轮次、不新建待办、不改变路由）；
   * - 节点已通过、下一节点无人处理（#107）：仅动作本人、任务已同意、实例审批中且流程已停留在下一审批节点、
   *   下一节点尚无任何处理记录（含会签部分同意、节点尚未结束）时可用；下一节点为结束节点（实例已通过）、实例已结束、
   *   驳回 / 退回 / 转交动作均不可撤回。
   * 两个分支均不设时限、不接收审批备注，并写审批历史 withdraw_approve（归属原审批节点原轮次、原任务 id、操作人本人）；
   * 原同意历史保留。
   */
  async withdrawApproveTask(
    rawTaskId: unknown,
    input: unknown,
    user: SysUser,
  ): Promise<{ instance: FlowInstanceItem }> {
    // 撤回审批不弹审批备注，请求体不参与业务（不写入审批备注）
    void input;
    const taskId = typeof rawTaskId === 'number' ? rawTaskId : Number(rawTaskId);
    if (!Number.isInteger(taskId) || taskId <= 0) {
      throw new ApiError(404, '审批任务不存在');
    }
    const task = await this.FlowTask.findOne({ id: taskId });
    if (!task) {
      throw new ApiError(404, '审批任务不存在');
    }
    if (Number(task.assigneeId) !== Number(user.id)) {
      throw new ApiError(403, '仅任务处理人可撤回审批');
    }
    if (task.status === 'rejected') {
      throw new ApiError(400, '驳回 / 退回的审批动作不能撤回审批');
    }
    if (task.status === 'transferred') {
      throw new ApiError(400, '已转交的审批任务不能撤回审批');
    }
    if (task.status === 'cancelled') {
      throw new ApiError(400, '该审批任务已取消，不能撤回审批');
    }
    if (task.status !== 'approved') {
      throw new ApiError(400, '该审批任务尚未处理，不能撤回审批');
    }
    const instance = await this.FlowInstance.findOne({ id: Number(task.instanceId) });
    if (!instance) {
      throw new ApiError(404, '流程实例不存在');
    }
    if (instance.status === 'approved') {
      throw new ApiError(400, '流程已通过（下一节点为结束节点），不能撤回审批');
    }
    if (instance.status !== 'running') {
      throw new ApiError(400, '流程实例已结束，不能撤回审批');
    }
    const definition = readStoredDefinition(instance.definition);
    if (!isV3FlowDefinition(definition)) {
      throw new ApiError(400, '旧版流程实例不支持撤回审批');
    }
    const node = findNode(definition, task.nodeId);
    if (!node || node.type !== 'approval') {
      throw new ApiError(400, '审批任务节点无效');
    }
    const currentNodeId = instance.currentNodeId ?? null;
    if (currentNodeId === task.nodeId) {
      return this.withdrawCounterSignApprove(task, instance, node, user);
    }
    if (!currentNodeId) {
      throw new ApiError(400, '审批节点尚未通过，不能撤回审批');
    }
    const currentNode = findNode(definition, currentNodeId);
    if (!currentNode || currentNode.type !== 'approval') {
      throw new ApiError(400, '流程未停留在下一审批节点，不能撤回审批');
    }
    const instanceId = Number(instance.id);
    const ctx = await this.loadInstanceRoundContext(instance);
    const nextNodeState = this.nodeRoundState(
      currentNodeId,
      ctx.records,
      ctx.taskRows,
      ctx.taskRounds,
      ctx.recordRounds,
    );
    if (nextNodeState.hasProcessing) {
      throw new ApiError(400, this.withdrawApproveCutoffMessage(currentNode.name));
    }
    const { records, taskRows, routeRows } = ctx;
    const lastRoute = routeRows[routeRows.length - 1];
    if (!lastRoute || lastRoute.nodeId !== task.nodeId || lastRoute.targetNodeId !== currentNodeId) {
      throw new ApiError(400, '该审批动作已被后续流转覆盖，不能撤回审批');
    }
    const taskRound = ctx.taskRounds.get(taskId) ?? 1;
    let maxRoundAtNode = 0;
    for (const row of taskRows) {
      if (row.nodeId === task.nodeId) {
        maxRoundAtNode = Math.max(maxRoundAtNode, ctx.taskRounds.get(Number(row.id)) ?? 1);
      }
    }
    const roundRecords = records.filter(
      (record) => record.nodeId === task.nodeId && (ctx.recordRounds.get(Number(record.id)) ?? 1) === taskRound,
    );
    const approvedBySelf = roundRecords.some(
      (record) =>
        record.action === 'approve' &&
        Number(record.taskId) === taskId &&
        Number(record.operatorId) === Number(user.id),
    );
    if (taskRound !== maxRoundAtNode || roundRecords.some((record) => record.action === 'reject') || !approvedBySelf) {
      throw new ApiError(400, '仅通过类审批动作可撤回审批');
    }

    const now = new Date();
    // 原子迁移：仅实例仍 running、仍停留在下一节点且下一节点本轮仍无任何处理记录时生效（并发重复撤回 / 下一节点抢先处理时失败）
    const cutoff = this.buildWithdrawCutoffClause(ctx, currentNodeId, nextNodeState.round ?? 1);
    const won = await this.rawAffectedRows(
      'UPDATE `flow_instance` SET `current_node_id` = ? ' +
        "WHERE `id` = ? AND `status` = 'running' AND `current_node_id` = ?" +
        cutoff.sql,
      [task.nodeId, instanceId, currentNodeId, ...cutoff.params],
    );
    if (won !== 1) {
      const fresh = await this.FlowInstance.findOne({ id: instanceId });
      if (fresh && fresh.status === 'approved') {
        throw new ApiError(400, '流程已通过（下一节点为结束节点），不能撤回审批');
      }
      if (fresh && fresh.status !== 'running') {
        throw new ApiError(400, '流程实例已结束，不能撤回审批');
      }
      if (fresh && fresh.currentNodeId === currentNodeId && (await this.currentNodeHasProcessing(fresh))) {
        throw new ApiError(400, this.withdrawApproveCutoffMessage(currentNode.name));
      }
      throw new ApiError(400, '该审批动作已被后续流转覆盖，不能撤回审批');
    }

    // 取消下一节点待办（流程回到原节点后，下一节点本轮到达作废；重新通过时再按新轮次生成待办）
    const nextTasks = await this.FlowTask.find({ instanceId, nodeId: currentNodeId });
    for (const nextTask of nextTasks) {
      if (nextTask.status === 'pending') {
        await this.FlowTask.update(
          { id: nextTask.id, status: 'pending' },
          { status: 'cancelled', comment: null, completedAt: now },
        );
      }
    }
    await this.FlowApprovalRecord.create({
      instanceId,
      nodeId: task.nodeId,
      nodeName: task.nodeName,
      taskId,
      round: taskRound,
      operatorId: Number(user.id),
      action: 'withdraw_approve',
      comment: null,
      targetNodeId: null,
      targetNodeName: null,
      targetUserId: null,
      buttonId: null,
      buttonCode: null,
      buttonLabel: null,
    });
    // 按实例快照重新生成原节点全部审批人的新一轮待办（或签此前被自动取消的同事也恢复待办）
    const newRound = maxRoundAtNode + 1;
    for (const approverId of approverUserIdsOf(node)) {
      await this.FlowTask.create({
        instanceId,
        nodeId: node.id,
        nodeName: node.name,
        assigneeId: approverId,
        status: 'pending',
        round: newRound,
        comment: null,
        completedAt: null,
      });
    }
    const refreshed = await this.FlowInstance.findOne({ id: instanceId });
    return { instance: await this.toInstanceItem(refreshed ?? instance) };
  }

  /**
   * 撤回审批 · 会签进行中分支（#118，ADR-0024 增补）：仅会签节点、本人、任务已同意、实例仍停留在该节点、
   * 任务属于当前最大轮次、本轮无驳回记录且存在本人同意记录时，把本人任务在同一轮由 approved 原子改回 pending
   * （清空审批备注与完成时间）；不重置其他审批人、不新增轮次 / 待办、不改变实例当前节点与路由，追加 withdraw_approve 历史。
   * 并发重复撤回或状态已变化（实例已流转 / 任务状态已变）时 CAS 失败并安全拒绝。
   */
  private async withdrawCounterSignApprove(
    task: FlowTask,
    instance: FlowInstance,
    node: FlowApprovalNode,
    user: SysUser,
  ): Promise<{ instance: FlowInstanceItem }> {
    if (multiModeOf(node) !== 'and') {
      throw new ApiError(400, '当前节点不是会签进行中，不能撤回审批');
    }
    const taskId = Number(task.id);
    const instanceId = Number(instance.id);
    const userId = Number(user.id);
    const ctx = await this.loadInstanceRoundContext(instance);
    const nodeState = this.nodeRoundState(node.id, ctx.records, ctx.taskRows, ctx.taskRounds, ctx.recordRounds);
    const taskRound = ctx.taskRounds.get(taskId) ?? 1;
    if (nodeState.round === null || taskRound !== nodeState.round) {
      throw new ApiError(400, '该审批任务不属于当前轮次，不能撤回审批');
    }
    const roundRecords = ctx.records.filter(
      (record) => record.nodeId === node.id && (ctx.recordRounds.get(Number(record.id)) ?? 1) === taskRound,
    );
    if (roundRecords.some((record) => record.action === 'reject')) {
      throw new ApiError(400, '本轮审批已有驳回记录，不能撤回审批');
    }
    const approvedBySelf = roundRecords.some(
      (record) =>
        record.action === 'approve' && Number(record.taskId) === taskId && Number(record.operatorId) === userId,
    );
    if (!approvedBySelf) {
      throw new ApiError(400, '未找到本人的同意记录，不能撤回审批');
    }
    // 原子迁移：仅任务仍 approved（本人、本轮）、实例仍 running 且停在该节点时生效；不新增/取消任务、不改实例与路由
    const persistedRound = this.persistedRoundOf(task);
    const roundClause = persistedRound === null ? '' : ' AND t.`round` = ?';
    const params: unknown[] = [taskId, userId];
    if (persistedRound !== null) {
      params.push(persistedRound);
    }
    const won = await this.rawAffectedRows(
      'UPDATE `flow_task` t JOIN `flow_instance` i ON i.`id` = t.`instance_id` ' +
        "SET t.`status` = 'pending', t.`comment` = NULL, t.`completed_at` = NULL " +
        "WHERE t.`id` = ? AND t.`status` = 'approved' AND t.`assignee_id` = ?" +
        " AND i.`status` = 'running' AND i.`current_node_id` = t.`node_id`" +
        roundClause,
      params,
    );
    if (won !== 1) {
      const freshTask = await this.FlowTask.findOne({ id: taskId });
      const freshInstance = await this.FlowInstance.findOne({ id: instanceId });
      if (freshInstance && freshInstance.status === 'approved') {
        throw new ApiError(400, '流程已通过（下一节点为结束节点），不能撤回审批');
      }
      if (freshInstance && freshInstance.status !== 'running') {
        throw new ApiError(400, '流程实例已结束，不能撤回审批');
      }
      if (freshInstance && freshInstance.currentNodeId !== task.nodeId) {
        throw new ApiError(400, '流程已流转，不能撤回审批');
      }
      if (freshTask && freshTask.status === 'pending') {
        throw new ApiError(400, '该审批任务已撤回或状态已变化，不能撤回审批');
      }
      throw new ApiError(400, '该审批任务状态已变化，不能撤回审批');
    }
    await this.FlowApprovalRecord.create({
      instanceId,
      nodeId: task.nodeId,
      nodeName: task.nodeName,
      taskId,
      round: taskRound,
      operatorId: userId,
      action: 'withdraw_approve',
      comment: null,
      targetNodeId: null,
      targetNodeName: null,
      targetUserId: null,
      buttonId: null,
      buttonCode: null,
      buttonLabel: null,
    });
    const refreshed = await this.FlowInstance.findOne({ id: instanceId });
    return { instance: await this.toInstanceItem(refreshed ?? instance) };
  }

  /** 撤回审批截止拒绝文案（下一节点已有同意 / 驳回 / 转交记录） */
  private withdrawApproveCutoffMessage(nodeName: string | undefined): string {
    return nodeName ? `下一节点「${nodeName}」已有处理记录，不能撤回审批` : '下一节点已有处理记录，不能撤回审批';
  }

  /**
   * 撤回转交（#108，Spec #102 / ADR-0024）：被转交人尚未处理前，转交人收回转交任务——
   * 被转交人的待办置为 cancelled（展示「未处理」），为转交人在同一节点同一轮新建待办（不增轮次），
   * 审批历史记 transfer_revoke（操作人为转交人，可带审批备注）。
   * 仅直接转交关系（该待办由当前用户最近一次转交产生）、任务仍待处理、实例审批中且停留在该节点时可用。
   */
  async revokeTransfer(rawTaskId: unknown, input: unknown, user: SysUser): Promise<{ instance: FlowInstanceItem }> {
    return this.undoTransfer('transfer_revoke', rawTaskId, input, user);
  }

  /**
   * 退回转交人（#108，Spec #102 / ADR-0024）：被转交人尚未处理前，把转交任务退回给直接转交人——
   * 被转交人的待办置为 cancelled（展示「未处理」），为直接转交人在同一节点同一轮新建待办（不增轮次），
   * 审批历史记 transfer_return（操作人为被转交人，可带审批备注）。
   * 仅直接转交关系（C 只能退回直接转交人 B，不能越过 B 退回 A）、任务仍待处理、实例审批中且停留在该节点时可用。
   */
  async returnTransfer(rawTaskId: unknown, input: unknown, user: SysUser): Promise<{ instance: FlowInstanceItem }> {
    return this.undoTransfer('transfer_return', rawTaskId, input, user);
  }

  /**
   * 转交任务撤回 / 退回的统一实现（#108）：taskId 为被转交人的待办任务 id。
   * 校验顺序：任务存在 → 直接转交关系与操作人（转交人 / 被转交人）→ 任务仍待处理 → 实例审批中且停留在该节点；
   * 原子取消被转交人任务（CAS：并发重复请求只有一个成功）后为直接转交人新建同节点同轮待办并写审批历史。
   */
  private async undoTransfer(
    action: 'transfer_revoke' | 'transfer_return',
    rawTaskId: unknown,
    input: unknown,
    user: SysUser,
  ): Promise<{ instance: FlowInstanceItem }> {
    const isRevoke = action === 'transfer_revoke';
    const actionLabel = isRevoke ? '撤回转交' : '退回转交人';
    const taskId = typeof rawTaskId === 'number' ? rawTaskId : Number(rawTaskId);
    if (!Number.isInteger(taskId) || taskId <= 0) {
      throw new ApiError(404, '审批任务不存在');
    }
    const task = await this.FlowTask.findOne({ id: taskId });
    if (!task) {
      throw new ApiError(404, '审批任务不存在');
    }
    const instance = await this.FlowInstance.findOne({ id: Number(task.instanceId) });
    if (!instance) {
      throw new ApiError(404, '流程实例不存在');
    }
    const comment = parseCommentInput(input);
    const instanceId = Number(instance.id);
    const records = await this.FlowApprovalRecord.find({ instanceId });
    const taskRows = await this.FlowTask.find({ instanceId });
    const source = this.deriveTransferSources(records, taskRows).get(taskId) ?? null;
    if (!source) {
      throw new ApiError(400, `该审批任务不是转交任务，不能${actionLabel}`);
    }
    const userId = Number(user.id);
    if (isRevoke && source.operatorId !== userId) {
      throw new ApiError(403, '仅转交人可撤回转交');
    }
    if (!isRevoke && Number(task.assigneeId) !== userId) {
      throw new ApiError(403, '仅被转交人可退回转交人');
    }
    if (task.status === 'cancelled') {
      throw new ApiError(400, `该审批任务已取消，不能${actionLabel}`);
    }
    if (task.status !== 'pending') {
      throw new ApiError(400, `被转交人已处理，不能${actionLabel}`);
    }
    if (instance.status !== 'running') {
      throw new ApiError(400, `流程实例已结束，不能${actionLabel}`);
    }
    if (instance.currentNodeId !== task.nodeId) {
      throw new ApiError(400, `该审批任务已失效，不能${actionLabel}`);
    }
    const now = new Date();
    // 原子取消被转交人的待办（仅 pending、实例 running 且停留在该节点时生效）：并发重复请求只有一个成功
    if (!(await this.claimTask(task, 'cancelled', null, now))) {
      const freshTask = await this.FlowTask.findOne({ id: taskId });
      if (freshTask && freshTask.status === 'cancelled') {
        throw new ApiError(400, `该审批任务已取消，不能${actionLabel}`);
      }
      if (freshTask && freshTask.status !== 'pending') {
        throw new ApiError(400, `被转交人已处理，不能${actionLabel}`);
      }
      const freshInstance = await this.FlowInstance.findOne({ id: instanceId });
      if (freshInstance && freshInstance.status !== 'running') {
        throw new ApiError(400, `流程实例已结束，不能${actionLabel}`);
      }
      throw new ApiError(400, `该审批任务已失效，不能${actionLabel}`);
    }
    const round = this.persistedRoundOf(task);
    // 直接转交人（转交人）：为他在同一节点同一轮新建待办（同轮内不增轮次）
    await this.FlowTask.create({
      instanceId,
      nodeId: task.nodeId,
      nodeName: task.nodeName,
      assigneeId: source.operatorId,
      status: 'pending',
      round,
      comment: null,
      completedAt: null,
    });
    await this.FlowApprovalRecord.create({
      instanceId,
      nodeId: task.nodeId,
      nodeName: task.nodeName,
      taskId,
      round,
      operatorId: userId,
      action,
      comment,
      targetNodeId: null,
      targetNodeName: null,
      // 记录对方用户：撤回转交记录被转交人；退回转交人记录直接转交人
      targetUserId: isRevoke ? Number(task.assigneeId) : source.operatorId,
    });
    const refreshed = await this.FlowInstance.findOne({ id: instanceId });
    return { instance: await this.toInstanceItem(refreshed ?? instance) };
  }

  /**
   * 推导由转交产生的任务与直接转交记录的对应关系（#108；并复用于旧实例轮次推导）：
   * 按转交记录顺序，为每条转交记录匹配同节点、目标用户一致、任务 id 大于来源任务且尚未归属的最小任务
   * （已持久化轮次时仅匹配同轮任务）；用于判定撤回转交 / 退回转交人只对直接转交关系生效。
   */
  private deriveTransferSources(
    records: FlowApprovalRecord[],
    taskRows: FlowTask[],
  ): Map<number, { sourceTaskId: number; operatorId: number; targetUserId: number }> {
    const result = new Map<number, { sourceTaskId: number; operatorId: number; targetUserId: number }>();
    const tasksByNode = new Map<string, FlowTask[]>();
    for (const task of taskRows) {
      const bucket = tasksByNode.get(task.nodeId) ?? [];
      bucket.push(task);
      tasksByNode.set(task.nodeId, bucket);
    }
    const sortedRecords = [...records].sort((a, b) => Number(a.id) - Number(b.id));
    for (const record of sortedRecords) {
      if (record.action !== 'transfer') continue;
      const sourceTaskId = record.taskId === null || record.taskId === undefined ? null : Number(record.taskId);
      const targetUserId =
        record.targetUserId === null || record.targetUserId === undefined ? null : Number(record.targetUserId);
      if (sourceTaskId === null || targetUserId === null) continue;
      const recordRound = this.persistedRoundOf(record);
      const candidate = (tasksByNode.get(record.nodeId) ?? [])
        .filter((task) => {
          if (Number(task.assigneeId) !== targetUserId || Number(task.id) <= sourceTaskId) return false;
          if (result.has(Number(task.id))) return false;
          const taskRound = this.persistedRoundOf(task);
          if (recordRound !== null && taskRound !== null && recordRound !== taskRound) return false;
          return true;
        })
        .sort((a, b) => Number(a.id) - Number(b.id))[0];
      if (candidate) {
        result.set(Number(candidate.id), {
          sourceTaskId,
          operatorId: Number(record.operatorId),
          targetUserId,
        });
      }
    }
    return result;
  }

  /**
   * 转交任务动作能力（#108）：仅当前节点上仍待处理且由转交产生的任务——
   * 直接转交人可撤回转交（transferRevokeTaskIds），被转交人可退回转交人（transferReturnTaskIds）；
   * 被转交人一旦处理（同意 / 驳回 / 再转交）任务不再 pending，两能力自然消失。
   */
  private buildTransferCapabilities(
    instance: FlowInstance,
    records: FlowApprovalRecord[],
    taskRows: FlowTask[],
    userId: number,
  ): { transferRevokeTaskIds: number[]; transferReturnTaskIds: number[] } {
    const result = { transferRevokeTaskIds: [] as number[], transferReturnTaskIds: [] as number[] };
    if (instance.status !== 'running' || !instance.currentNodeId) {
      return result;
    }
    const transferSources = this.deriveTransferSources(records, taskRows);
    if (transferSources.size === 0) {
      return result;
    }
    for (const task of taskRows) {
      if (task.status !== 'pending' || task.nodeId !== instance.currentNodeId) continue;
      const source = transferSources.get(Number(task.id));
      if (!source) continue;
      if (source.operatorId === userId) {
        result.transferRevokeTaskIds.push(Number(task.id));
      }
      if (Number(task.assigneeId) === userId) {
        result.transferReturnTaskIds.push(Number(task.id));
      }
    }
    return result;
  }

  /**
   * 撤回：发起人仅在实例审批中（running）且当前停留节点尚无任何处理记录（同意 / 驳回 / 转交；会签部分同意亦算已处理）
   * 时可撤回（#105；旧版非 v3 在途实例保持原规则）。实例与记录变为 withdrawn，其余待办任务取消，
   * 审批历史追加撤回记录（不对应任务）；重复撤回 / 已结束 / 当前节点已有人处理时撤回被拒。
   */
  async withdrawFlow(rawInstanceId: unknown, input: unknown, user: SysUser): Promise<{ instance: FlowInstanceItem }> {
    const id = typeof rawInstanceId === 'number' ? rawInstanceId : Number(rawInstanceId);
    if (!Number.isInteger(id) || id <= 0) {
      throw new ApiError(404, '流程实例不存在');
    }
    const instance = await this.FlowInstance.findOne({ id });
    if (!instance) {
      throw new ApiError(404, '流程实例不存在');
    }
    if (Number(instance.initiatorId) !== Number(user.id)) {
      throw new ApiError(403, '仅发起人可撤回该流程实例');
    }
    const comment = parseCommentInput(input);
    if (instance.status === 'withdrawn') {
      throw new ApiError(400, '流程实例已撤回，不能重复撤回');
    }
    if (instance.status !== 'running') {
      throw new ApiError(400, '流程实例已结束，不能撤回');
    }

    const definition = readStoredDefinition(instance.definition);
    const currentNode = findNode(definition, instance.currentNodeId ?? null);
    const v3 = isV3FlowDefinition(definition);
    let cutoff: { sql: string; params: unknown[] } = { sql: '', params: [] };
    if (v3) {
      const ctx = await this.loadInstanceRoundContext(instance);
      const nodeState = this.nodeRoundState(
        instance.currentNodeId ?? null,
        ctx.records,
        ctx.taskRows,
        ctx.taskRounds,
        ctx.recordRounds,
      );
      if (nodeState.hasProcessing) {
        throw new ApiError(400, this.withdrawCutoffMessage(currentNode?.name));
      }
      if (instance.currentNodeId && nodeState.round !== null) {
        cutoff = this.buildWithdrawCutoffClause(ctx, instance.currentNodeId, nodeState.round);
      }
    }
    const now = new Date();
    // 原子状态迁移：仅 running 且（v3）当前节点本轮仍无处理记录的请求成功，并发重复撤回只有一个生效
    const won = await this.rawAffectedRows(
      "UPDATE `flow_instance` SET `status` = 'withdrawn', `current_node_id` = NULL, `finished_at` = ? " +
        `WHERE \`id\` = ? AND \`status\` = 'running'${cutoff.sql}`,
      [now, id, ...cutoff.params],
    );
    if (won !== 1) {
      const fresh = await this.FlowInstance.findOne({ id });
      if (fresh && fresh.status === 'withdrawn') {
        throw new ApiError(400, '流程实例已撤回，不能重复撤回');
      }
      if (fresh && fresh.status === 'running' && v3 && (await this.currentNodeHasProcessing(fresh))) {
        throw new ApiError(400, this.withdrawCutoffMessage(currentNode?.name));
      }
      throw new ApiError(400, '流程实例已结束，不能撤回');
    }
    const tasks = await this.FlowTask.find({ instanceId: id });
    for (const task of tasks) {
      if (task.status === 'pending') {
        await this.FlowTask.update(
          { id: task.id, status: 'pending' },
          { status: 'cancelled', comment: null, completedAt: now },
        );
      }
    }
    await this.FlowApprovalRecord.create({
      instanceId: id,
      nodeId: instance.currentNodeId ?? 'start',
      nodeName: currentNode?.name ?? '开始',
      taskId: null,
      round: await this.currentRoundForNode(id, instance.currentNodeId ?? null),
      operatorId: Number(user.id),
      action: 'withdraw',
      comment,
      targetNodeId: null,
      targetNodeName: null,
      targetUserId: null,
    });
    const form = await this.FormDef.findOne({ id: Number(instance.formId) });
    if (form) {
      await this.writeRecordFlowState(form.tableName, Number(instance.recordId), 'withdrawn', id);
    }
    const refreshed = await this.FlowInstance.findOne({ id });
    return { instance: await this.toInstanceItem(refreshed ?? instance) };
  }

  /** 发起人撤回截止拒绝文案（当前停留节点已有同意 / 驳回 / 转交记录） */
  private withdrawCutoffMessage(nodeName: string | undefined): string {
    return nodeName ? `当前节点「${nodeName}」已有处理记录，不能撤回` : '当前节点已有处理记录，不能撤回';
  }

  /**
   * 当前停留节点本轮是否已有处理记录（同意 approve / 驳回 reject / 转交 transfer）：
   * 仅统计当前轮次（持久化轮次优先，旧实例按推导轮次）；会签中只同意了部分人（节点尚未结束）同样视为已有人处理。
   */
  private async currentNodeHasProcessing(instance: FlowInstance): Promise<boolean> {
    const nodeId = instance.currentNodeId ?? null;
    if (!nodeId) {
      return false;
    }
    const ctx = await this.loadInstanceRoundContext(instance);
    return this.nodeRoundState(nodeId, ctx.records, ctx.taskRows, ctx.taskRounds, ctx.recordRounds).hasProcessing;
  }

  /** 加载实例的轮次上下文（任务 / 记录 / 路由 + resolveRounds 推导后的轮次映射） */
  private async loadInstanceRoundContext(instance: FlowInstance): Promise<InstanceRoundContext> {
    const instanceId = Number(instance.id);
    const definition = readStoredDefinition(instance.definition);
    const records = (await this.FlowApprovalRecord.find({ instanceId })).sort((a, b) => Number(a.id) - Number(b.id));
    const taskRows = (await this.FlowTask.find({ instanceId })).sort((a, b) => Number(a.id) - Number(b.id));
    const routeRows = (await this.FlowRoute.find({ instanceId })).sort((a, b) => Number(a.id) - Number(b.id));
    const roundView = this.resolveRounds(definition, instance, records, taskRows, routeRows, new Map());
    return {
      records,
      taskRows,
      routeRows,
      taskRounds: roundView.taskRounds,
      recordRounds: roundView.recordRounds,
    };
  }

  /**
   * 节点当前轮次（该节点任务与记录的有效轮次取最大）与「本轮是否已有处理记录」：
   * 无任务且无记录时轮次为 null、未处理。
   */
  private nodeRoundState(
    nodeId: string | null,
    records: FlowApprovalRecord[],
    taskRows: FlowTask[],
    taskRounds: Map<number, number>,
    recordRounds: Map<number, number>,
  ): { round: number | null; hasProcessing: boolean } {
    if (!nodeId) {
      return { round: null, hasProcessing: false };
    }
    let round: number | null = null;
    for (const task of taskRows) {
      if (task.nodeId !== nodeId) continue;
      const value = taskRounds.get(Number(task.id)) ?? 1;
      if (round === null || value > round) round = value;
    }
    for (const record of records) {
      if (record.nodeId !== nodeId) continue;
      const value = recordRounds.get(Number(record.id)) ?? 1;
      if (round === null || value > round) round = value;
    }
    if (round === null) {
      return { round: null, hasProcessing: false };
    }
    return { round, hasProcessing: this.hasProcessingInRound(records, recordRounds, nodeId, round) };
  }

  /** 节点指定轮次是否已有处理记录（同意 / 驳回 / 转交；仅统计该轮次） */
  private hasProcessingInRound(
    records: FlowApprovalRecord[],
    recordRounds: Map<number, number>,
    nodeId: string,
    round: number,
  ): boolean {
    return records.some(
      (record) =>
        record.nodeId === nodeId &&
        (recordRounds.get(Number(record.id)) ?? 1) === round &&
        isProcessingAction(record.action),
    );
  }

  /**
   * 撤回 SQL CAS 的「当前节点本轮尚无处理记录」条件（与 nodeRoundState 语义一致）：
   * - 有持久化轮次：r.round = 当前轮次；
   * - 旧实例（r.round 为 NULL）：按推导轮次，关联任务属于本轮的旧任务（round 为 NULL）同样纳入，
   *   保证并发新写入（旧任务产生的处理记录 round 为 NULL）不会被漏判。
   */
  private buildWithdrawCutoffClause(
    ctx: InstanceRoundContext,
    nodeId: string,
    round: number,
  ): { sql: string; params: unknown[] } {
    const base =
      ' AND NOT EXISTS (SELECT 1 FROM `flow_approval_record` r WHERE r.`instance_id` = `flow_instance`.`id`' +
      ' AND r.`node_id` = `flow_instance`.`current_node_id`' +
      " AND r.`action` IN ('approve', 'reject', 'transfer')";
    const legacyTaskIds = ctx.taskRows
      .filter(
        (task) =>
          task.nodeId === nodeId &&
          this.persistedRoundOf(task) === null &&
          (ctx.taskRounds.get(Number(task.id)) ?? 1) === round,
      )
      .map((task) => Number(task.id));
    if (legacyTaskIds.length === 0) {
      return { sql: `${base} AND r.\`round\` = ?)`, params: [round] };
    }
    const placeholders = legacyTaskIds.map(() => '?').join(', ');
    return {
      sql: `${base} AND (r.\`round\` = ? OR (r.\`round\` IS NULL AND r.\`task_id\` IN (${placeholders}))))`,
      params: [round, ...legacyTaskIds],
    };
  }

  /**
   * 发起人撤回能力（#105）：仅发起人本人、实例审批中（running），且 v3 实例当前停留节点本轮尚无任何处理记录时为 true；
   * 旧版（非 v3）在途实例不适用新撤回截止条件（按快照走完）。
   */
  private async isInstanceWithdrawable(
    instance: FlowInstance,
    definition: StoredFlowDefinition,
    userId: number,
    ctx?: InstanceRoundContext,
  ): Promise<boolean> {
    if (Number(instance.initiatorId) !== Number(userId)) {
      return false;
    }
    if (instance.status !== 'running' || !instance.currentNodeId) {
      return false;
    }
    if (!isV3FlowDefinition(definition)) {
      return true;
    }
    const roundCtx = ctx ?? (await this.loadInstanceRoundContext(instance));
    return !this.nodeRoundState(
      instance.currentNodeId,
      roundCtx.records,
      roundCtx.taskRows,
      roundCtx.taskRounds,
      roundCtx.recordRounds,
    ).hasProcessing;
  }

  /** 执行原子条件更新（CAS）并返回受影响行数：model: null 直接读取驱动结果（affectedRows） */
  private async rawAffectedRows(sql: string, params: unknown[]): Promise<number> {
    const result = await rawQuery(this.FlowTask, sql, params);
    return Number(result.affectedRows ?? 0);
  }

  /**
   * 原子认领待办任务：单条条件 UPDATE（JOIN 实例表）仅当任务仍为 pending、实例仍为 running 且停留在该任务节点时生效，
   * 返回是否认领成功；并发重复请求（同一任务重复提交 / 或签同节点多人同时处理）只有一个能认领成功。
   */
  private async claimTask(
    task: FlowTask,
    status: 'approved' | 'rejected' | 'transferred' | 'cancelled',
    comment: string | null,
    now: Date,
  ): Promise<boolean> {
    const affected = await this.rawAffectedRows(
      'UPDATE `flow_task` t JOIN `flow_instance` i ON i.`id` = t.`instance_id` ' +
        'SET t.`status` = ?, t.`comment` = ?, t.`completed_at` = ? ' +
        "WHERE t.`id` = ? AND t.`status` = 'pending' AND i.`status` = 'running' AND i.`current_node_id` = t.`node_id`",
      [status, comment, now, Number(task.id)],
    );
    return affected === 1;
  }

  /** 认领失败后按最新任务 / 实例状态给出与前置校验一致的错误响应（并发重复请求的失败方） */
  private async diagnoseClaimFailure(task: FlowTask): Promise<never> {
    const freshTask = await this.FlowTask.findOne({ id: Number(task.id) });
    if (freshTask) {
      if (freshTask.status === 'cancelled') {
        throw new ApiError(400, '该审批任务已取消（或签已由其他审批人处理），不能处理');
      }
      if (freshTask.status !== 'pending') {
        throw new ApiError(400, '该审批任务已处理，不能重复处理');
      }
    }
    const instance = await this.FlowInstance.findOne({ id: Number(task.instanceId) });
    if (!instance) {
      throw new ApiError(404, '流程实例不存在');
    }
    if (instance.status !== 'running') {
      throw new ApiError(400, '流程实例已结束，不能处理');
    }
    if (instance.currentNodeId !== task.nodeId) {
      throw new ApiError(400, '该审批任务已失效，不能处理');
    }
    throw new ApiError(400, '该审批任务已处理，不能重复处理');
  }

  /**
   * 原子推进实例（CAS）：仅当实例仍为 running 且 currentNodeId 仍为 fromNodeId 时，
   * 推进到下一节点（nextNodeId）或结束 / 退回开始节点（nextNodeId 为 null → terminalStatus）；
   * 返回是否推进成功（并发重复请求只有一个返回 true）。
   */
  private async advanceInstance(
    instanceId: number,
    fromNodeId: string,
    nextNodeId: string | null,
    terminalStatus: 'approved' | 'rejected',
    now: Date,
  ): Promise<boolean> {
    const affected =
      nextNodeId === null
        ? await this.rawAffectedRows(
            'UPDATE `flow_instance` SET `status` = ?, `current_node_id` = NULL, `finished_at` = ? ' +
              "WHERE `id` = ? AND `status` = 'running' AND `current_node_id` = ?",
            [terminalStatus, now, instanceId, fromNodeId],
          )
        : await this.rawAffectedRows(
            "UPDATE `flow_instance` SET `current_node_id` = ? WHERE `id` = ? AND `status` = 'running' AND `current_node_id` = ?",
            [nextNodeId, instanceId, fromNodeId],
          );
    return affected === 1;
  }

  /** 校验任务可处理（存在、处理人匹配、仍为待处理、实例审批中且停留在该节点）；同意/驳回/转交共用 */
  private async loadTaskForAction(rawTaskId: unknown, user: SysUser): Promise<FlowTask> {
    const taskId = typeof rawTaskId === 'number' ? rawTaskId : Number(rawTaskId);
    if (!Number.isInteger(taskId) || taskId <= 0) {
      throw new ApiError(404, '审批任务不存在');
    }
    const task = await this.FlowTask.findOne({ id: taskId });
    if (!task) {
      throw new ApiError(404, '审批任务不存在');
    }
    if (Number(task.assigneeId) !== Number(user.id)) {
      throw new ApiError(403, '仅任务处理人可处理该审批任务');
    }
    if (task.status === 'cancelled') {
      throw new ApiError(400, '该审批任务已取消（或签已由其他审批人处理），不能处理');
    }
    if (task.status !== 'pending') {
      throw new ApiError(400, '该审批任务已处理，不能重复处理');
    }
    return task;
  }

  /** 校验任务所属实例仍在审批中且当前节点与任务节点一致 */
  private async loadRunningInstanceForTask(task: FlowTask): Promise<FlowInstance> {
    const instance = await this.FlowInstance.findOne({ id: Number(task.instanceId) });
    if (!instance) {
      throw new ApiError(404, '流程实例不存在');
    }
    if (instance.status !== 'running') {
      throw new ApiError(400, '流程实例已结束，不能处理');
    }
    if (instance.currentNodeId !== task.nodeId) {
      throw new ApiError(400, '该审批任务已失效，不能处理');
    }
    return instance;
  }

  /** 解析所点审批按钮对应的普通出线（旧版快照：多条出线为人工分支必须指定；单出线缺省走唯一出线） */
  private resolveApproveEdge(
    definition: LegacyFlowDefinition,
    nodeId: string,
    requestedEdgeId: string | null,
  ): LegacyFlowEdge {
    const outgoing = definition.edges.filter((edge) => edge.sourceNodeId === nodeId && !isReturnEdge(edge));
    if (outgoing.length === 0) {
      throw new ApiError(400, '流程定义无效：审批节点缺少出线');
    }
    if (requestedEdgeId !== null) {
      const edge = outgoing.find((item) => item.id === requestedEdgeId);
      if (!edge) {
        throw new ApiError(400, '审批按钮不合法：所选按钮不对应本节点的出线');
      }
      return edge;
    }
    if (outgoing.length > 1) {
      throw new ApiError(400, '该审批节点配置了多个审批按钮，请选择要执行的按钮');
    }
    return outgoing[0];
  }

  /** 解析连线按钮（旧版快照：本地覆盖 label/icon/visible + 按钮目录 buttonId）：缺省使用标准默认按钮（同意/驳回）；icon 仅取显式配置 */
  private resolveEdgeButton(
    edge: LegacyFlowEdge | null,
    catalog: SysButton[],
    fallback: { code: string; label: string; icon: string },
  ): ResolvedEdgeButton {
    const config = edge?.button ?? null;
    const catalogButton =
      config && config.buttonId !== null
        ? catalog.find((button) => Number(button.id) === config.buttonId)
        : catalog.find((button) => button.code === fallback.code);
    const label = config?.label ?? catalogButton?.name ?? fallback.label;
    // 审批连线按钮未显式配 icon = 真无图标（不回退按钮目录/默认按钮图标）
    const icon = config?.icon ?? fallback.icon;
    return {
      buttonId: config?.buttonId ?? (catalogButton ? Number(catalogButton.id) : null),
      code: catalogButton?.code ?? fallback.code,
      label,
      icon: icon ?? '',
      visible: config?.visible ?? true,
    };
  }

  /** 当前审批节点可点的审批按钮组（旧版快照：各普通出线绑定按钮；单出线未配置为默认同意） */
  private buildActionButtons(
    definition: LegacyFlowDefinition,
    node: FlowApprovalNode,
    catalog: SysButton[],
  ): FlowActionButton[] {
    return definition.edges
      .filter((edge) => edge.sourceNodeId === node.id && !isReturnEdge(edge))
      .map((edge) => {
        const target = findNode(definition, edge.targetNodeId);
        const resolved = this.resolveEdgeButton(edge, catalog, DEFAULT_APPROVE_BUTTON);
        return {
          edgeId: edge.id,
          targetNodeId: edge.targetNodeId,
          targetNodeName: target?.name ?? edge.targetNodeId,
          targetNodeType: target?.type ?? 'approval',
          ...resolved,
          name: resolved.label,
          commentEnabled: commentEnabledOf(node),
        };
      });
  }

  /** v3 审批按钮 = 当前审批节点全部出线快照（按钮名称/图标/目标节点） */
  private buildV3ActionButtons(definition: FlowDefinition, node: FlowApprovalNode): FlowActionButton[] {
    return definition.edges
      .filter((edge) => edge.sourceNodeId === node.id)
      .map((edge) => {
        const target = findNode(definition, edge.targetNodeId);
        const button = edge.button ?? { name: '同意', icon: null };
        return {
          edgeId: edge.id,
          targetNodeId: edge.targetNodeId,
          targetNodeName: target?.name ?? edge.targetNodeId,
          targetNodeType: target?.type ?? 'approval',
          buttonId: null,
          code: null,
          name: button.name,
          label: button.name,
          icon: button.icon ?? '',
          visible: true,
          commentEnabled: commentEnabledOfButton(button, node),
        };
      });
  }

  /** 当前审批节点可点的退回按钮组（旧版快照：退回线各绑定按钮；无退回线为默认驳回，退回默认目标） */
  private buildRejectButtons(
    definition: LegacyFlowDefinition,
    node: FlowApprovalNode,
    catalog: SysButton[],
  ): FlowRejectButton[] {
    const returnEdges = definition.edges.filter((edge) => edge.sourceNodeId === node.id && isReturnEdge(edge));
    if (returnEdges.length > 0) {
      return returnEdges.map((edge) => {
        const target = findNode(definition, edge.targetNodeId);
        return {
          edgeId: edge.id,
          targetNodeId: edge.targetNodeId,
          targetNodeName: target?.name ?? edge.targetNodeId,
          ...this.resolveEdgeButton(edge, catalog, DEFAULT_REJECT_BUTTON),
        };
      });
    }
    const defaultTarget = this.rejectTargetsForNode(definition, node.id)[0];
    if (!defaultTarget) {
      return [];
    }
    return [
      {
        edgeId: null,
        targetNodeId: defaultTarget.id,
        targetNodeName: defaultTarget.name,
        ...this.resolveEdgeButton(null, catalog, DEFAULT_REJECT_BUTTON),
      },
    ];
  }

  /**
   * 节点允许的驳回目标（默认目标排最前）：
   * - 节点有退回线：可选目标为退回线指向的节点；上一审批节点在退回线内时排最前，否则取首条退回线目标；
   * - 无退回线：唯一目标为上一审批节点（无上一审批节点时为开始节点）。
   */
  private rejectTargetsForNode(definition: LegacyFlowDefinition, nodeId: string): StoredFlowNode[] {
    const returnTargets = returnTargetsOf(definition, nodeId);
    if (returnTargets.length === 0) {
      const fallback = previousApprovalNode(definition, nodeId) ?? findStartNode(definition);
      return fallback ? [fallback] : [];
    }
    const previous = previousApprovalNode(definition, nodeId);
    if (previous) {
      const index = returnTargets.findIndex((node) => node.id === previous.id);
      if (index > 0) {
        const ordered = [...returnTargets];
        const [preferred] = ordered.splice(index, 1);
        ordered.unshift(preferred);
        return ordered;
      }
    }
    return returnTargets;
  }

  /** 校验并解析驳回目标（旧版快照）：省略 targetNodeId 取默认目标；显式目标必须在该节点允许的驳回目标内 */
  private resolveRejectTarget(
    definition: LegacyFlowDefinition,
    nodeId: string,
    requestedTargetId: string | null,
  ): StoredFlowNode {
    const targets = this.rejectTargetsForNode(definition, nodeId);
    const defaultTarget = targets[0];
    if (!defaultTarget) {
      throw new ApiError(400, '流程定义无效：无法确定驳回目标');
    }
    if (requestedTargetId === null) {
      return defaultTarget;
    }
    const requested = findNode(definition, requestedTargetId);
    if (!requested) {
      throw new ApiError(400, `驳回目标不合法：节点「${requestedTargetId}」不存在`);
    }
    if (returnTargetsOf(definition, nodeId).length > 0) {
      if (!targets.some((node) => node.id === requestedTargetId)) {
        throw new ApiError(400, '驳回目标不合法：只能退回退回线指向的更早节点');
      }
    } else if (requestedTargetId !== defaultTarget.id) {
      throw new ApiError(400, '该审批节点未配置退回线，驳回只能退回上一审批节点');
    }
    if (requested.type !== 'start' && requested.type !== 'approval') {
      throw new ApiError(400, '驳回目标不合法：只能退回更早的审批节点或开始节点');
    }
    return requested;
  }

  /** 旧版快照实例当前节点的驳回目标（非审批中或当前节点非审批节点时为空） */
  private resolveRejectTargetsOfInstance(definition: LegacyFlowDefinition, instance: FlowInstance): StoredFlowNode[] {
    if (instance.status !== 'running' || !instance.currentNodeId) {
      return [];
    }
    const current = findNode(definition, instance.currentNodeId);
    if (!current || current.type !== 'approval') {
      return [];
    }
    return this.rejectTargetsForNode(definition, current.id);
  }

  /**
   * 工作台列表排序（ADR-0026）：`sortField` / `sortOrder` 经白名单校验（非法字段或方向 400），
   * 默认按 `createdAt` 倒序（最新在前）；同值按 tiebreaker 以相同方向稳定兜底。
   * 各页签的字段白名单与取值函数由调用方按返回列定义。
   */
  private sortFlowCenterList<T>(
    list: T[],
    query: TableSortInput,
    fields: Readonly<Record<string, (item: T) => FlowCenterSortValue>>,
    tiebreaker: (item: T) => number,
  ): T[] {
    const field = parseSortFieldParam(query.sortField) ?? DEFAULT_TABLE_SORT_FIELD;
    const order = parseSortOrderParam(query.sortOrder) ?? DEFAULT_TABLE_SORT_ORDER;
    const getter = fields[field];
    if (!getter) {
      throw new ApiError(400, `不支持的排序字段「${field}」`);
    }
    const factor = order === 'asc' ? 1 : -1;
    return [...list].sort((a, b) => {
      const compared = compareFlowCenterSortValues(getter(a), getter(b));
      if (compared !== 0) {
        return compared * factor;
      }
      return (tiebreaker(a) - tiebreaker(b)) * factor;
    });
  }

  /**
   * 我的待办：当前用户待处理的审批任务（默认按任务创建时间倒序，统一分页形状；支持白名单列排序）。
   * keyword 可选：按记录标题 / 流程名称 / 节点名称忽略大小写过滤（`total` 为过滤后的总数）。
   */
  async listTodo(user: SysUser, query: ListQuery & TableSortInput): Promise<ListPage<FlowTodoItem>> {
    const keyword = normalizeKeyword(query.keyword);
    const tasks = (await this.FlowTask.find({ assigneeId: Number(user.id) })).filter(
      (task) => task.status === 'pending',
    );
    const instancesById = await this.loadFlowInstancesByIds(tasks.map((task) => Number(task.instanceId)));
    interface TodoRow {
      item: FlowTodoItem;
      createdAt: number | null;
    }
    const rows: TodoRow[] = [];
    for (const task of tasks) {
      const instance = instancesById.get(Number(task.instanceId));
      if (!instance || instance.status !== 'running' || instance.currentNodeId !== task.nodeId) {
        continue;
      }
      if (!matchesKeyword(keyword, [instance.recordTitle, instance.flowName, task.nodeName])) {
        continue;
      }
      rows.push({
        item: {
          taskId: Number(task.id),
          instanceId: Number(instance.id),
          flowId: Number(instance.flowId),
          flowName: instance.flowName,
          formId: Number(instance.formId),
          formName: instance.formName,
          recordId: Number(instance.recordId),
          recordTitle: instance.recordTitle,
          nodeId: task.nodeId,
          nodeName: task.nodeName,
          initiatorId: Number(instance.initiatorId),
          initiatorName: null,
          startedAt: formatDateTime(instance.startedAt),
        },
        createdAt: sortableTimestamp(task.createdAt),
      });
    }
    const userNames = await this.loadUserNames(rows.map((row) => row.item.initiatorId));
    for (const row of rows) {
      row.item.initiatorName = userNames.get(row.item.initiatorId) ?? null;
    }
    const sorted = this.sortFlowCenterList(
      rows,
      query,
      {
        taskId: (row) => row.item.taskId,
        instanceId: (row) => row.item.instanceId,
        flowId: (row) => row.item.flowId,
        flowName: (row) => row.item.flowName,
        formId: (row) => row.item.formId,
        formName: (row) => row.item.formName,
        recordId: (row) => row.item.recordId,
        recordTitle: (row) => row.item.recordTitle,
        nodeId: (row) => row.item.nodeId,
        nodeName: (row) => row.item.nodeName,
        initiatorId: (row) => row.item.initiatorId,
        initiatorName: (row) => row.item.initiatorName,
        startedAt: (row) => row.item.startedAt,
        createdAt: (row) => row.createdAt,
      },
      (row) => row.item.taskId,
    );
    return paginate(
      sorted.map((row) => row.item),
      query,
    );
  }

  /**
   * 我的已办：当前用户已处理的审批任务（同意 / 驳回 / 转交；被或签取消与待办任务不属于已办；
   * 默认按任务创建时间倒序，统一分页形状；支持白名单列排序）。
   * keyword 可选：按记录标题 / 流程名称 / 节点名称忽略大小写过滤（`total` 为过滤后的总数）。
   */
  async listDone(user: SysUser, query: ListQuery & TableSortInput): Promise<ListPage<FlowDoneItem>> {
    const keyword = normalizeKeyword(query.keyword);
    const doneStatuses: string[] = ['approved', 'rejected', 'transferred'];
    const tasks = (await this.FlowTask.find({ assigneeId: Number(user.id) })).filter((task) =>
      doneStatuses.includes(task.status),
    );
    const instancesById = await this.loadFlowInstancesByIds(tasks.map((task) => Number(task.instanceId)));
    interface DoneRow {
      item: FlowDoneItem;
      createdAt: number | null;
    }
    const rows: DoneRow[] = [];
    for (const task of tasks) {
      const instance = instancesById.get(Number(task.instanceId));
      if (!instance) {
        continue;
      }
      if (!matchesKeyword(keyword, [instance.recordTitle, instance.flowName, task.nodeName])) {
        continue;
      }
      const action = task.status === 'approved' ? 'approve' : task.status === 'rejected' ? 'reject' : 'transfer';
      rows.push({
        item: {
          taskId: Number(task.id),
          instanceId: Number(instance.id),
          flowId: Number(instance.flowId),
          flowName: instance.flowName,
          formId: Number(instance.formId),
          formName: instance.formName,
          recordId: Number(instance.recordId),
          recordTitle: instance.recordTitle,
          nodeId: task.nodeId,
          nodeName: task.nodeName,
          action,
          comment: task.comment ?? null,
          operatorId: Number(task.assigneeId),
          completedAt: formatDateTime(task.completedAt),
        },
        createdAt: sortableTimestamp(task.createdAt),
      });
    }
    const sorted = this.sortFlowCenterList(
      rows,
      query,
      {
        taskId: (row) => row.item.taskId,
        instanceId: (row) => row.item.instanceId,
        flowId: (row) => row.item.flowId,
        flowName: (row) => row.item.flowName,
        formId: (row) => row.item.formId,
        formName: (row) => row.item.formName,
        recordId: (row) => row.item.recordId,
        recordTitle: (row) => row.item.recordTitle,
        nodeId: (row) => row.item.nodeId,
        nodeName: (row) => row.item.nodeName,
        action: (row) => row.item.action,
        comment: (row) => row.item.comment,
        operatorId: (row) => row.item.operatorId,
        completedAt: (row) => row.item.completedAt,
        createdAt: (row) => row.createdAt,
      },
      (row) => row.item.taskId,
    );
    return paginate(
      sorted.map((row) => row.item),
      query,
    );
  }

  /**
   * 我发起的：当前用户发起过的全部流程实例（默认按实例创建时间倒序，统一分页形状；支持白名单列排序）。
   * keyword 可选：按记录标题 / 流程名称 / 当前节点名称忽略大小写过滤（`total` 为过滤后的总数）。
   * 每项附带当前用户（发起人）的动作能力（#105：是否可撤回，前端据此渲染「撤回」按钮）。
   */
  async listStarted(user: SysUser, query: ListQuery & TableSortInput): Promise<ListPage<FlowStartedItem>> {
    const keyword = normalizeKeyword(query.keyword);
    const instances = await this.FlowInstance.find({ initiatorId: Number(user.id) });
    const userNames = await this.loadUserNames(instances.map((instance) => Number(instance.initiatorId)));
    interface StartedRow {
      item: FlowStartedItem;
      createdAt: number | null;
    }
    const rows: StartedRow[] = [];
    for (const instance of instances) {
      const definition = readStoredDefinition(instance.definition);
      const item = this.instanceToItem(instance, userNames, definition);
      if (!matchesKeyword(keyword, [item.recordTitle, item.flowName, item.currentNodeName])) {
        continue;
      }
      rows.push({
        item: {
          ...item,
          capabilities: {
            withdrawInstance: await this.isInstanceWithdrawable(instance, definition, Number(user.id)),
            withdrawApproveTaskIds: [],
          },
        },
        createdAt: sortableTimestamp(instance.createdAt),
      });
    }
    const sorted = this.sortFlowCenterList(
      rows,
      query,
      {
        id: (row) => row.item.id,
        flowId: (row) => row.item.flowId,
        flowName: (row) => row.item.flowName,
        formId: (row) => row.item.formId,
        formName: (row) => row.item.formName,
        recordId: (row) => row.item.recordId,
        recordTitle: (row) => row.item.recordTitle,
        status: (row) => row.item.status,
        currentNodeId: (row) => row.item.currentNodeId,
        currentNodeName: (row) => row.item.currentNodeName,
        initiatorId: (row) => row.item.initiatorId,
        initiatorName: (row) => row.item.initiatorName,
        startedAt: (row) => row.item.startedAt,
        finishedAt: (row) => row.item.finishedAt,
        createdAt: (row) => row.createdAt,
      },
      (row) => row.item.id,
    );
    return paginate(
      sorted.map((row) => row.item),
      query,
    );
  }

  /**
   * 抄送我的：抄送给当前用户的抄送记录（默认按抄送记录创建时间倒序，统一分页形状；支持白名单列排序）。
   * keyword 可选：按记录标题 / 流程名称 / 节点名称忽略大小写过滤（`total` 为过滤后的总数）。
   */
  async listCc(user: SysUser, query: ListQuery & TableSortInput): Promise<ListPage<FlowCcItem>> {
    const keyword = normalizeKeyword(query.keyword);
    const ccRecords = await this.FlowCcRecord.find({ recipientId: Number(user.id) });
    const instancesById = await this.loadFlowInstancesByIds(ccRecords.map((record) => Number(record.instanceId)));
    interface CcRow {
      item: FlowCcItem;
      createdAt: number | null;
    }
    const rows: CcRow[] = [];
    for (const ccRecord of ccRecords) {
      const instance = instancesById.get(Number(ccRecord.instanceId));
      if (!instance) {
        continue;
      }
      if (!matchesKeyword(keyword, [instance.recordTitle, instance.flowName, ccRecord.nodeName])) {
        continue;
      }
      rows.push({
        item: {
          id: Number(ccRecord.id),
          instanceId: Number(instance.id),
          flowId: Number(instance.flowId),
          flowName: instance.flowName,
          formId: Number(instance.formId),
          formName: instance.formName,
          recordId: Number(instance.recordId),
          recordTitle: instance.recordTitle,
          nodeId: ccRecord.nodeId,
          nodeName: ccRecord.nodeName,
          initiatorId: Number(instance.initiatorId),
          initiatorName: null,
          startedAt: formatDateTime(instance.startedAt),
          createdAt: formatDateTime(ccRecord.createdAt),
        },
        createdAt: sortableTimestamp(ccRecord.createdAt),
      });
    }
    const userNames = await this.loadUserNames(rows.map((row) => row.item.initiatorId));
    for (const row of rows) {
      row.item.initiatorName = userNames.get(row.item.initiatorId) ?? null;
    }
    const sorted = this.sortFlowCenterList(
      rows,
      query,
      {
        id: (row) => row.item.id,
        instanceId: (row) => row.item.instanceId,
        flowId: (row) => row.item.flowId,
        flowName: (row) => row.item.flowName,
        formId: (row) => row.item.formId,
        formName: (row) => row.item.formName,
        recordId: (row) => row.item.recordId,
        recordTitle: (row) => row.item.recordTitle,
        nodeId: (row) => row.item.nodeId,
        nodeName: (row) => row.item.nodeName,
        initiatorId: (row) => row.item.initiatorId,
        initiatorName: (row) => row.item.initiatorName,
        startedAt: (row) => row.item.startedAt,
        createdAt: (row) => row.createdAt,
      },
      (row) => row.item.id,
    );
    return paginate(
      sorted.map((row) => row.item),
      query,
    );
  }

  /**
   * 工作台「草稿」：当前用户创建、所属表单（未软删）已绑定至少一个未软删流程、且 flow_status = none 的业务记录。
   * - 仅本人创建（created_by = 当前用户）；未绑定流程的表单记录不列出；
   * - 标题按记录标题推导规则（deriveRecordTitle，与流程实例 recordTitle 一致）；
   * - keyword 可选：按记录标题 / 表单名忽略大小写过滤；
   * - 跨表单合并后默认按创建时间倒序（同时间按记录 id 倒序），按统一分页形状返回；支持白名单列排序。
   */
  async listDrafts(user: SysUser, query: ListQuery & TableSortInput): Promise<ListPage<FlowDraftItem>> {
    const keyword = normalizeKeyword(query.keyword);
    const menuContext = await this.createDraftMenuContextResolver(user);
    const boundFlows = (await this.FlowDef.find()).filter(
      (flow) => !flow.isDeleted && flow.formId !== null && flow.formId !== undefined,
    );
    const formIds = [
      ...new Set(boundFlows.map((flow) => Number(flow.formId)).filter((id) => Number.isInteger(id) && id > 0)),
    ].sort((a, b) => a - b);
    interface DraftEntry {
      item: FlowDraftItem;
      createdTs: number;
      updatedTs: number | null;
    }
    const entries: DraftEntry[] = [];
    for (const formId of formIds) {
      const form = await this.FormDef.findOne({ id: formId });
      if (!form || form.isDeleted) {
        continue;
      }
      const meta = this.formService.toFormItem(form);
      const table = quoteIdentifier(meta.tableName);
      const result = await rawQuery(
        this.FormDef,
        `SELECT * FROM ${table} WHERE is_deleted = 0 AND (flow_status IS NULL OR flow_status = 'none') ` +
          'AND created_by = ? ORDER BY created_at DESC, id DESC',
        [Number(user.id)],
      );
      const rows = rawQueryRows(result);
      if (rows.length === 0) {
        continue;
      }
      const { permissionMenuId, submitMenuId } = await menuContext(formId);
      for (const row of rows) {
        const recordId = Number(row.id);
        const recordTitle = deriveRecordTitle(meta.fields, row, recordId).slice(0, MAX_RECORD_TITLE_LENGTH);
        if (!matchesKeyword(keyword, [recordTitle, form.name])) {
          continue;
        }
        const createdTs =
          row.created_at instanceof Date ? row.created_at.getTime() : Date.parse(String(row.created_at));
        entries.push({
          item: {
            recordId,
            formId: Number(meta.id),
            formName: form.name,
            recordTitle,
            createdAt: formatDateTime(row.created_at),
            updatedAt: formatDateTime(row.updated_at),
            permissionMenuId,
            submitMenuId,
          },
          createdTs: Number.isFinite(createdTs) ? createdTs : 0,
          updatedTs: sortableTimestamp(row.updated_at),
        });
      }
    }
    const sorted = this.sortFlowCenterList(
      entries,
      query,
      {
        recordId: (entry) => entry.item.recordId,
        formId: (entry) => entry.item.formId,
        formName: (entry) => entry.item.formName,
        recordTitle: (entry) => entry.item.recordTitle,
        createdAt: (entry) => entry.createdTs,
        updatedAt: (entry) => entry.updatedTs,
      },
      (entry) => entry.item.recordId,
    );
    return paginate(
      sorted.map((entry) => entry.item),
      query,
    );
  }

  /**
   * 草稿页签的菜单上下文解析器（按表单 id 缓存结果）：非管理员仅凭视图菜单保存的草稿，
   * 打开继续编辑/提交时需要可用的入口菜单——优先用户可访问且指向该表单的表单菜单（写记录仅需菜单权限，
   * 提交审批按其 submit 默认按钮配置与授权）；否则找指向该表单（数据源为该表单的未软删视图）的视图菜单：
   * 写记录入口须具备按钮权限 menu:<menuId>:edit（编辑草稿），提交审批入口须具备 menu:<menuId>:submit；
   * 找不到可用菜单时返回 null，由保存/提交接口按权限自然拒绝（不绕过服务端校验）。
   * 超管 admin 视为拥有全部菜单与按钮权限（与服务端权限绕过规则一致）。
   */
  private async createDraftMenuContextResolver(
    user: SysUser,
  ): Promise<(formId: number) => Promise<{ permissionMenuId: number | null; submitMenuId: number | null }>> {
    const isAdmin = isSuperAdmin(user);
    const permissions = isAdmin ? null : await this.permissionService.getUserPermissions(user);
    const grantedMenuIds = permissions ? new Set(permissions.menuIds) : null;
    const grantedButtonCodes = permissions ? new Set(permissions.buttonCodes) : null;
    const hasButton = (code: string): boolean => grantedButtonCodes === null || grantedButtonCodes.has(code);
    const allMenus = (await this.SysMenu.find().order('sort', 'asc').order('id', 'asc')).filter(
      (menu) => !menu.isDeleted,
    );
    const accessibleMenus = allMenus.filter((menu) => grantedMenuIds === null || grantedMenuIds.has(Number(menu.id)));
    const formMenus = accessibleMenus.filter((menu) => menu.contentType === 'form');
    const viewMenus = accessibleMenus.filter(
      (menu) =>
        menu.contentType === 'view' && menu.target !== null && menu.target !== undefined && Number(menu.target) > 0,
    );
    const viewFormIds = new Map<number, number | null>();
    const viewFormIdOf = async (viewId: number): Promise<number | null> => {
      if (viewFormIds.has(viewId)) {
        return viewFormIds.get(viewId) ?? null;
      }
      const view = await this.ViewDef.findOne({ id: viewId });
      const formId =
        view && !view.isDeleted && view.formId !== null && view.formId !== undefined ? Number(view.formId) : null;
      viewFormIds.set(viewId, formId);
      return formId;
    };
    const cache = new Map<number, { permissionMenuId: number | null; submitMenuId: number | null }>();
    return async (formId: number) => {
      const cached = cache.get(formId);
      if (cached) {
        return cached;
      }
      const formMenu = formMenus.find(
        (menu) => menu.target !== null && menu.target !== undefined && Number(menu.target) === formId,
      );
      if (formMenu) {
        const resolved = { permissionMenuId: Number(formMenu.id), submitMenuId: Number(formMenu.id) };
        cache.set(formId, resolved);
        return resolved;
      }
      let permissionMenuId: number | null = null;
      let submitMenuId: number | null = null;
      for (const menu of viewMenus) {
        if (permissionMenuId !== null && submitMenuId !== null) {
          break;
        }
        const menuId = Number(menu.id);
        const viewFormId = await viewFormIdOf(Number(menu.target));
        if (viewFormId !== formId) {
          continue;
        }
        if (permissionMenuId === null && hasButton(menuButtonCode(menuId, 'edit'))) {
          permissionMenuId = menuId;
        }
        if (submitMenuId === null && hasButton(menuButtonCode(menuId, 'submit'))) {
          submitMenuId = menuId;
        }
      }
      const resolved = { permissionMenuId, submitMenuId };
      cache.set(formId, resolved);
      return resolved;
    };
  }

  /**
   * 删除本人草稿：仅记录创建人本人、且记录仍为草稿（flow_status = none，未提交审批）时可软删。
   * 记录不存在/所属表单已删 404；非草稿（审批中/已通过等）400；非本人创建 403。
   */
  async deleteDraft(rawFormId: unknown, rawRecordId: unknown, user: SysUser): Promise<void> {
    const formId = Number(rawFormId);
    const recordId = Number(rawRecordId);
    if (!Number.isInteger(formId) || formId <= 0) {
      throw new ApiError(400, '表单 ID 不正确');
    }
    if (!Number.isInteger(recordId) || recordId <= 0) {
      throw new ApiError(400, '记录 ID 不正确');
    }
    const form = await this.FormDef.findOne({ id: formId });
    if (!form || form.isDeleted) {
      throw new ApiError(404, '草稿不存在');
    }
    const meta = this.formService.toFormItem(form);
    const table = quoteIdentifier(meta.tableName);
    const result = await rawQuery(this.FormDef, `SELECT * FROM ${table} WHERE id = ? AND is_deleted = 0 LIMIT 1`, [
      recordId,
    ]);
    const row = (Array.isArray(result.rows) ? result.rows : [])[0];
    if (!row) {
      throw new ApiError(404, '草稿不存在');
    }
    const flowStatus = row.flow_status === null || row.flow_status === undefined ? 'none' : String(row.flow_status);
    if (flowStatus !== 'none') {
      throw new ApiError(400, '仅草稿可删除');
    }
    if (Number(row.created_by) !== Number(user.id)) {
      throw new ApiError(403, '只能删除本人的草稿');
    }
    await rawQuery(
      this.FormDef,
      `UPDATE ${table} SET is_deleted = 1, deleted_by = ?, deleted_at = NOW(), updated_by = ?, updated_at = NOW() WHERE id = ? AND is_deleted = 0`,
      [Number(user.id), Number(user.id), recordId],
    );
  }

  /** 流程详情：业务记录只读 + 审批历史 + 进度；仅发起人、任务处理人（含已处理）、抄送人与超管可查看 */
  async getInstanceDetail(rawId: unknown, user: SysUser): Promise<FlowDetail> {
    const id = typeof rawId === 'number' ? rawId : Number(rawId);
    if (!Number.isInteger(id) || id <= 0) {
      throw new ApiError(404, '流程实例不存在');
    }
    const instance = await this.FlowInstance.findOne({ id });
    if (!instance) {
      throw new ApiError(404, '流程实例不存在');
    }
    const instanceCcRecords = await this.FlowCcRecord.find({ instanceId: id });
    if (!isSuperAdmin(user)) {
      let allowed = Number(instance.initiatorId) === Number(user.id);
      if (!allowed) {
        const tasks = await this.FlowTask.find({ instanceId: id });
        allowed = tasks.some((task) => Number(task.assigneeId) === Number(user.id));
      }
      if (!allowed) {
        allowed = instanceCcRecords.some((record) => Number(record.recipientId) === Number(user.id));
      }
      if (!allowed) {
        throw new ApiError(403, '无权查看该流程实例');
      }
    }
    return this.buildFlowDetail(instance, user);
  }

  /**
   * 按业务记录读取流程进度与审批历史（审批记录业务组件用）：仅需登录（与表单记录读接口权限一致，
   * 不要求 flow-center 菜单权限）；按记录 flow_instance_id 定位实例，缺失时回退该记录最新实例；无实例返回 null。
   * 动作能力字段按当前登录用户计算（记录只读详情页据此渲染撤回等按钮）。
   */
  async getRecordFlowDetail(rawFormId: unknown, rawRecordId: unknown, user: SysUser): Promise<FlowDetail | null> {
    const form = await this.formService.getActiveForm(rawFormId);
    const record = await this.formRecordService.getRecord(rawFormId, rawRecordId);
    let instance: FlowInstance | null = null;
    if (record.flowInstanceId !== null) {
      instance = await this.FlowInstance.findOne({ id: record.flowInstanceId });
    }
    if (!instance) {
      const candidates = (await this.FlowInstance.find({ formId: Number(form.id), recordId: record.id })).sort(
        (a, b) => Number(b.id) - Number(a.id),
      );
      instance = candidates[0] ?? null;
    }
    if (!instance) {
      return null;
    }
    return this.buildFlowDetail(instance, user);
  }

  /** 组装流程详情（实例 + 业务记录只读 + 字段元数据 + 进度 + 审批历史 + 任务状态 + 审批按钮 + 当前用户动作能力）
   *  v3 实例：审批按钮 = 当前节点全部出线快照（名称/图标/目标），驳回线也是普通出线按钮（rejectButtons/rejectTargets 为空）；
   *  旧版在途实例：按快照返回旧 actionButtons / rejectButtons / rejectTargets 与旧进度。
   */
  private async buildFlowDetail(instance: FlowInstance, user: SysUser): Promise<FlowDetail> {
    const id = Number(instance.id);
    const storedDefinition = readStoredDefinition(instance.definition);
    const v3 = isV3FlowDefinition(storedDefinition);
    const catalog = v3 ? [] : await this.SysButton.find().order('sort', 'asc').order('id', 'asc');

    // 业务记录（只读；记录或表单之后被软删时返回 null / 空字段）
    let record: FormRecordItem | null;
    const formId = Number(instance.formId);
    try {
      record = await this.formRecordService.getRecord(formId, Number(instance.recordId));
    } catch {
      record = null;
    }
    let fields: FormField[] = [];
    const form = await this.FormDef.findOne({ id: formId });
    if (form && !form.isDeleted) {
      fields = this.formService
        .toFormItem(form)
        .fields.filter((field) => !field.hidden)
        .map((field) => ({ ...field }));
    }

    // 审批历史（按记录 id 升序）与任务状态
    const records = (await this.FlowApprovalRecord.find({ instanceId: id })).sort(
      (a, b) => Number(a.id) - Number(b.id),
    );
    const taskRows = (await this.FlowTask.find({ instanceId: id })).sort((a, b) => Number(a.id) - Number(b.id));
    // 只按详情实际引用到的用户 ID 精确查姓名（发起人、操作人/转交目标、任务处理人），不做全量用户映射
    const userNames = await this.loadUserNames([
      Number(instance.initiatorId),
      ...records.flatMap((item) => [
        Number(item.operatorId),
        ...(item.targetUserId === null || item.targetUserId === undefined ? [] : [Number(item.targetUserId)]),
      ]),
      ...taskRows.map((item) => Number(item.assigneeId)),
    ]);
    // 出线路由记录（按记录 id 升序）
    const routeRows = (await this.FlowRoute.find({ instanceId: id })).sort((a, b) => Number(a.id) - Number(b.id));
    // 轮次视图（按节点 + 轮次聚合；旧实例无 round 时按路由与任务顺序回放推导）
    const roundView = this.resolveRounds(storedDefinition, instance, records, taskRows, routeRows, userNames);

    const history: FlowHistoryItem[] = records.map((item) => {
      const targetUserId =
        item.targetUserId === null || item.targetUserId === undefined ? null : Number(item.targetUserId);
      return {
        id: Number(item.id),
        nodeId: item.nodeId,
        nodeName: item.nodeName,
        round: roundView.recordRounds.get(Number(item.id)) ?? 1,
        operatorId: Number(item.operatorId),
        operatorName: userNames.get(Number(item.operatorId)) ?? null,
        action: item.action,
        comment: item.comment ?? null,
        targetNodeId: item.targetNodeId ?? null,
        targetNodeName: item.targetNodeName ?? null,
        targetUserId,
        targetUserName: targetUserId === null ? null : (userNames.get(targetUserId) ?? null),
        buttonId: item.buttonId === null || item.buttonId === undefined ? null : Number(item.buttonId),
        buttonCode: item.buttonCode ?? null,
        buttonLabel: item.buttonLabel ?? null,
        createdAt: formatDateTime(item.createdAt),
      };
    });

    // 任务处理状态（按任务 id 升序）：多人审批时展示谁已同意 / 谁待办 / 谁被或签取消
    const tasks: FlowTaskItem[] = taskRows.map((item) => ({
      id: Number(item.id),
      nodeId: item.nodeId,
      nodeName: item.nodeName,
      round: roundView.taskRounds.get(Number(item.id)) ?? 1,
      assigneeId: Number(item.assigneeId),
      assigneeName: userNames.get(Number(item.assigneeId)) ?? null,
      status: item.status,
      comment: item.comment ?? null,
      completedAt: formatDateTime(item.completedAt),
    }));

    // 已被同意过的节点（rejected / withdrawn 实例进度据此展示已完成节点）
    const approvedNodeIds = new Set(records.filter((item) => item.action === 'approve').map((item) => item.nodeId));

    let progress: FlowProgressItem[];
    let rejectTargets: FlowRejectTarget[];
    let actionButtons: FlowActionButton[];
    let rejectButtons: FlowRejectButton[];
    /** 当前审批动作是否启用审批备注（v3 按出线按钮聚合；旧版按节点级开关） */
    let commentEnabled: boolean;
    if (v3) {
      const definition = storedDefinition;
      const currentNode =
        instance.status === 'running' ? findNode(definition, instance.currentNodeId ?? null) : undefined;
      actionButtons =
        currentNode && currentNode.type === 'approval' ? this.buildV3ActionButtons(definition, currentNode) : [];
      commentEnabled = actionButtons.some((button) => button.commentEnabled);
      rejectTargets = [];
      rejectButtons = [];
      progress = this.buildV3Progress(
        definition,
        instance.status,
        instance.currentNodeId ?? null,
        routeRows,
        approvedNodeIds,
      );
    } else {
      const definition = storedDefinition;
      const instanceCcRecords = await this.FlowCcRecord.find({ instanceId: id });
      rejectTargets = this.resolveRejectTargetsOfInstance(definition, instance).map((node) => ({
        nodeId: node.id,
        nodeName: node.name,
      }));
      const currentNode =
        instance.status === 'running' ? findNode(definition, instance.currentNodeId ?? null) : undefined;
      actionButtons =
        currentNode && currentNode.type === 'approval' ? this.buildActionButtons(definition, currentNode, catalog) : [];
      rejectButtons =
        currentNode && currentNode.type === 'approval' ? this.buildRejectButtons(definition, currentNode, catalog) : [];
      commentEnabled = currentNode && currentNode.type === 'approval' ? commentEnabledOf(currentNode) : false;
      // 已到达过的抄送节点（抄送记录；rejected / withdrawn 实例进度据此展示已完成的抄送节点）
      const ccDoneNodeIds = new Set(instanceCcRecords.map((item) => item.nodeId));
      progress = this.buildProgress(
        definition,
        instance.status,
        instance.currentNodeId ?? null,
        routeRows,
        approvedNodeIds,
        ccDoneNodeIds,
      );
    }

    // 下一节点（当前停留节点）本轮是否已有处理记录：同意 / 驳回 / 转交（会签部分同意亦算已处理；仅统计本轮）
    const nextNodeHasProcessing = this.nodeRoundState(
      instance.currentNodeId ?? null,
      records,
      taskRows,
      roundView.taskRounds,
      roundView.recordRounds,
    ).hasProcessing;
    return {
      instance: this.instanceToItem(instance, userNames, storedDefinition),
      record,
      fields,
      progress,
      history,
      tasks,
      rounds: roundView.rounds,
      rejectTargets,
      actionButtons,
      rejectButtons,
      commentEnabled,
      nodePreviews: await this.buildNodePreviews(instance, progress),
      capabilities: {
        withdrawInstance: await this.isInstanceWithdrawable(instance, storedDefinition, Number(user.id), {
          records,
          taskRows,
          routeRows,
          taskRounds: roundView.taskRounds,
          recordRounds: roundView.recordRounds,
        }),
        withdrawApproveTaskIds: this.withdrawableApproveTaskIdsOf(
          instance,
          storedDefinition,
          records,
          taskRows,
          routeRows,
          roundView,
          Number(user.id),
          nextNodeHasProcessing,
        ),
        ...this.buildTransferCapabilities(instance, records, taskRows, Number(user.id)),
      },
    };
  }

  /**
   * 当前用户可撤回审批的任务 id 列表（v3、审批中且停留在审批节点）：
   * - 会签进行中（#118）：当前停留在会签节点、本轮无驳回记录时，本轮由当前用户同意且仍为 approved 的本人任务 id；
   * - 节点已通过、下一节点无人处理（#107）：下一节点尚无任何处理记录、且最近一次流转为原审批节点的「通过」类流转
   *   （该轮有同意记录且无驳回记录）时，返回原节点该轮中由当前用户通过的任务 id。
   * 仅动作本人可撤回；同节点其他审批人不可撤回；驳回 / 退回不可撤回。
   */
  private withdrawableApproveTaskIdsOf(
    instance: FlowInstance,
    definition: StoredFlowDefinition,
    records: FlowApprovalRecord[],
    taskRows: FlowTask[],
    routeRows: FlowRoute[],
    roundView: { taskRounds: Map<number, number>; recordRounds: Map<number, number> },
    userId: number,
    nextNodeHasProcessing: boolean,
  ): number[] {
    if (!isV3FlowDefinition(definition) || instance.status !== 'running' || !instance.currentNodeId) {
      return [];
    }
    const currentNode = findNode(definition, instance.currentNodeId);
    if (!currentNode || currentNode.type !== 'approval') {
      return [];
    }
    const approvedByUserInRound = (nodeId: string, round: number): number[] => {
      const roundRecords = records.filter(
        (record) => record.nodeId === nodeId && (roundView.recordRounds.get(Number(record.id)) ?? 1) === round,
      );
      if (
        roundRecords.some((record) => record.action === 'reject') ||
        !roundRecords.some((r) => r.action === 'approve')
      ) {
        return [];
      }
      const matched: number[] = [];
      for (const task of taskRows) {
        if (task.nodeId !== nodeId) continue;
        if ((roundView.taskRounds.get(Number(task.id)) ?? 1) !== round) continue;
        if (task.status !== 'approved') continue;
        if (Number(task.assigneeId) !== Number(userId)) continue;
        const approvedBySelf = roundRecords.some(
          (record) =>
            record.action === 'approve' &&
            Number(record.taskId) === Number(task.id) &&
            Number(record.operatorId) === Number(userId),
        );
        if (approvedBySelf) {
          matched.push(Number(task.id));
        }
      }
      return matched;
    };
    const taskIds = new Set<number>();
    // 会签进行中：当前节点即会签节点且尚未全部同意，已同意的本人可撤回本轮同意
    if (multiModeOf(currentNode) === 'and') {
      const nodeState = this.nodeRoundState(
        currentNode.id,
        records,
        taskRows,
        roundView.taskRounds,
        roundView.recordRounds,
      );
      if (nodeState.round !== null) {
        for (const id of approvedByUserInRound(currentNode.id, nodeState.round)) {
          taskIds.add(id);
        }
      }
    }
    // 节点已通过、下一节点无人处理：沿用 #107 原规则
    if (!nextNodeHasProcessing) {
      const sortedRoutes = [...routeRows].sort((a, b) => Number(a.id) - Number(b.id));
      const lastRoute = sortedRoutes[sortedRoutes.length - 1];
      const previousNode =
        lastRoute && lastRoute.targetNodeId === instance.currentNodeId
          ? findNode(definition, lastRoute.nodeId)
          : undefined;
      if (previousNode && previousNode.type === 'approval') {
        let maxRound = 0;
        for (const task of taskRows) {
          if (task.nodeId === previousNode.id) {
            maxRound = Math.max(maxRound, roundView.taskRounds.get(Number(task.id)) ?? 1);
          }
        }
        if (maxRound > 0) {
          for (const id of approvedByUserInRound(previousNode.id, maxRound)) {
            taskIds.add(id);
          }
        }
      }
    }
    return [...taskIds].sort((a, b) => a - b);
  }

  /**
   * 轮次聚合与推导（票 #106、ADR-0022）：
   * - 已持久化 round 的任务 / 记录直接采用；缺少轮次的旧实例按路由与任务顺序回放推导：
   *   同一审批节点每次到达按实例快照审批人顺序生成一批待办（按快照顺序循环），转交生成的任务经转交记录
   *   （taskId → targetUserId）归属同轮，动作记录随其关联任务归属同轮（撤回等无关联任务的记录归该节点当前最大轮）；
   * - 按「节点 + 轮次」聚合：轮次号、节点名与审批方式、该轮成员任务状态与时间、该轮动作记录、
   *   是否流程回退及目标节点、进入 / 结束时间（进行中的当前轮 endedAt 为 null），按进入时间升序。
   */
  private resolveRounds(
    definition: StoredFlowDefinition,
    instance: FlowInstance,
    records: FlowApprovalRecord[],
    taskRows: FlowTask[],
    routeRows: FlowRoute[],
    userNames: Map<number, string>,
  ): { taskRounds: Map<number, number>; recordRounds: Map<number, number>; rounds: FlowRoundItem[] } {
    const nodeById = new Map(definition.nodes.map((node) => [node.id, node]));
    const tasksByNode = new Map<string, FlowTask[]>();
    for (const task of taskRows) {
      const bucket = tasksByNode.get(task.nodeId) ?? [];
      bucket.push(task);
      tasksByNode.set(task.nodeId, bucket);
    }
    // 路由到达次数（目标节点为审批节点的路由）：作为旧实例推导的到达回放依据（快照审批人缺失时回退计数）
    const arrivalCountByNode = new Map<string, number>();
    for (const route of routeRows) {
      arrivalCountByNode.set(route.targetNodeId, (arrivalCountByNode.get(route.targetNodeId) ?? 0) + 1);
    }

    // 1) 推导：同节点每次到达生成一批快照审批人待办（按快照顺序循环）；转交生成的任务经转交记录归属同轮
    const derivedTaskRounds = new Map<number, number>();
    const transferSources = this.deriveTransferSources(records, taskRows);
    const transferCreatedSource = new Map<number, number>();
    for (const [createdTaskId, source] of transferSources) {
      transferCreatedSource.set(createdTaskId, source.sourceTaskId);
    }
    for (const [nodeId, nodeTasks] of tasksByNode) {
      const sorted = [...nodeTasks].sort((a, b) => Number(a.id) - Number(b.id));
      const node = nodeById.get(nodeId);
      const approvers = node && node.type === 'approval' ? approverUserIdsOf(node) : [];
      const approverIndex = new Map<number, number>();
      for (const userId of approvers) {
        if (!approverIndex.has(Number(userId))) {
          approverIndex.set(Number(userId), approverIndex.size);
        }
      }
      let currentRound = 0;
      const seenInRound = new Set<number>();
      for (const task of sorted) {
        const taskId = Number(task.id);
        const transferSource = transferCreatedSource.get(taskId);
        if (transferSource !== undefined && derivedTaskRounds.has(transferSource)) {
          derivedTaskRounds.set(taskId, derivedTaskRounds.get(transferSource)!);
          continue;
        }
        const assignee = Number(task.assigneeId);
        const index = approverIndex.get(assignee);
        if (index === undefined) {
          // 转交生成的待办（非快照审批人，未匹配到转交记录时）或快照无法解析审批人：归当前轮
          if (currentRound === 0) currentRound = 1;
          derivedTaskRounds.set(taskId, currentRound);
          continue;
        }
        if (currentRound === 0) {
          currentRound = 1;
        } else if (seenInRound.has(assignee) || (index === 0 && seenInRound.size > 0)) {
          currentRound += 1;
          seenInRound.clear();
        }
        seenInRound.add(assignee);
        derivedTaskRounds.set(taskId, currentRound);
      }
      // 旧快照审批人名单无法解析且节点被多次到达（路由回放次数）：按任务顺序均分到各轮（保守回退，不抛错）
      const arrivals = arrivalCountByNode.get(nodeId) ?? 0;
      if (approvers.length === 0 && arrivals > 1 && sorted.length > 0) {
        const total = sorted.length;
        for (let i = 0; i < total; i += 1) {
          const taskId = Number(sorted[i].id);
          derivedTaskRounds.set(taskId, Math.min(arrivals, Math.floor((i * arrivals) / total) + 1));
        }
      }
    }

    // 动作记录随其关联任务归属轮次；撤回 / 无关联任务的记录归该节点当前最大轮次
    const derivedRecordRounds = new Map<number, number>();
    for (const record of records) {
      const recordId = Number(record.id);
      const taskId = record.taskId === null || record.taskId === undefined ? null : Number(record.taskId);
      if (taskId !== null && derivedTaskRounds.has(taskId)) {
        derivedRecordRounds.set(recordId, derivedTaskRounds.get(taskId)!);
        continue;
      }
      let max = 0;
      for (const task of tasksByNode.get(record.nodeId) ?? []) {
        const round = derivedTaskRounds.get(Number(task.id)) ?? 0;
        if (round > max) max = round;
      }
      derivedRecordRounds.set(recordId, max > 0 ? max : 1);
    }

    // 2) 持久化轮次优先，缺省用推导值
    const taskRounds = new Map<number, number>();
    for (const task of taskRows) {
      const persisted = this.persistedRoundOf(task);
      taskRounds.set(Number(task.id), persisted ?? derivedTaskRounds.get(Number(task.id)) ?? 1);
    }
    const recordRounds = new Map<number, number>();
    for (const record of records) {
      const persisted = this.persistedRoundOf(record);
      recordRounds.set(Number(record.id), persisted ?? derivedRecordRounds.get(Number(record.id)) ?? 1);
    }

    // 3) 按「节点 + 轮次」聚合
    interface RoundBucket {
      nodeId: string;
      round: number;
      nodeName: string;
      tasks: FlowTask[];
      records: FlowApprovalRecord[];
    }
    const buckets = new Map<string, RoundBucket>();
    const bucketOf = (nodeId: string, round: number, nodeName: string): RoundBucket => {
      const key = `${nodeId}#${round}`;
      let bucket = buckets.get(key);
      if (!bucket) {
        bucket = { nodeId, round, nodeName, tasks: [], records: [] };
        buckets.set(key, bucket);
      } else if (bucket.nodeName === bucket.nodeId && nodeName) {
        bucket.nodeName = nodeName;
      }
      return bucket;
    };
    for (const task of taskRows) {
      const round = taskRounds.get(Number(task.id)) ?? 1;
      bucketOf(task.nodeId, round, task.nodeName).tasks.push(task);
    }
    for (const record of records) {
      const round = recordRounds.get(Number(record.id)) ?? 1;
      bucketOf(record.nodeId, round, record.nodeName).records.push(record);
    }

    // 当前活动轮：running 实例当前停留节点的最大轮次
    const maxRoundByNode = new Map<string, number>();
    for (const bucket of buckets.values()) {
      const current = maxRoundByNode.get(bucket.nodeId) ?? 0;
      if (bucket.round > current) maxRoundByNode.set(bucket.nodeId, bucket.round);
    }
    const activeNodeId = instance.status === 'running' ? (instance.currentNodeId ?? null) : null;
    const activeRound = activeNodeId !== null ? (maxRoundByNode.get(activeNodeId) ?? null) : null;

    const rounds: FlowRoundItem[] = [];
    for (const bucket of buckets.values()) {
      const sortedTasks = [...bucket.tasks].sort((a, b) => Number(a.id) - Number(b.id));
      const sortedRecords = [...bucket.records].sort((a, b) => Number(a.id) - Number(b.id));
      const node = nodeById.get(bucket.nodeId);
      const members: FlowRoundMember[] = sortedTasks.map((task) => ({
        taskId: Number(task.id),
        assigneeId: Number(task.assigneeId),
        assigneeName: userNames.get(Number(task.assigneeId)) ?? null,
        status: task.status,
        comment: task.comment ?? null,
        completedAt: formatDateTime(task.completedAt),
      }));
      const roundRecords: FlowRoundRecord[] = sortedRecords.map((record) => {
        const targetUserId =
          record.targetUserId === null || record.targetUserId === undefined ? null : Number(record.targetUserId);
        return {
          id: Number(record.id),
          operatorId: Number(record.operatorId),
          operatorName: userNames.get(Number(record.operatorId)) ?? null,
          action: record.action,
          comment: record.comment ?? null,
          targetNodeId: record.targetNodeId ?? null,
          targetNodeName: record.targetNodeName ?? null,
          targetUserId,
          targetUserName: targetUserId === null ? null : (userNames.get(targetUserId) ?? null),
          buttonLabel: record.buttonLabel ?? null,
          createdAt: formatDateTime(record.createdAt),
        };
      });
      const rejectRecord = sortedRecords.find((record) => record.action === 'reject') ?? null;
      const firstTask = sortedTasks[0] ?? null;
      const lastTask = sortedTasks[sortedTasks.length - 1] ?? null;
      const lastRecord = sortedRecords[sortedRecords.length - 1] ?? null;
      const startedAt = formatDateTime(firstTask?.createdAt ?? sortedRecords[0]?.createdAt ?? null);
      const isActive = activeNodeId !== null && bucket.nodeId === activeNodeId && bucket.round === activeRound;
      const endedAt = isActive
        ? null
        : formatDateTime(lastRecord?.createdAt ?? lastTask?.completedAt ?? lastTask?.createdAt ?? startedAt);
      const nodeName =
        bucket.nodeName && bucket.nodeName !== bucket.nodeId ? bucket.nodeName : (node?.name ?? bucket.nodeId);
      rounds.push({
        nodeId: bucket.nodeId,
        nodeName,
        round: bucket.round,
        multiMode: node && node.type === 'approval' ? multiModeOf(node) : null,
        members,
        records: roundRecords,
        isReturn: rejectRecord !== null,
        targetNodeId: rejectRecord?.targetNodeId ?? null,
        targetNodeName: rejectRecord?.targetNodeName ?? null,
        startedAt,
        endedAt,
      });
    }
    const firstOrderOf = (round: FlowRoundItem): number => {
      let min = Number.MAX_SAFE_INTEGER;
      for (const task of taskRows) {
        if (task.nodeId === round.nodeId && taskRounds.get(Number(task.id)) === round.round) {
          min = Math.min(min, Number(task.id));
        }
      }
      if (min !== Number.MAX_SAFE_INTEGER) return min;
      for (const record of records) {
        if (record.nodeId === round.nodeId && recordRounds.get(Number(record.id)) === round.round) {
          min = Math.min(min, RECORD_ONLY_ROUND_ORDER_OFFSET + Number(record.id));
        }
      }
      return min;
    };
    rounds.sort((a, b) => {
      const timeA = a.startedAt ?? '';
      const timeB = b.startedAt ?? '';
      if (timeA !== timeB) return timeA < timeB ? -1 : 1;
      return firstOrderOf(a) - firstOrderOf(b);
    });
    return { taskRounds, recordRounds, rounds };
  }

  /**
   * 选择要发起的流程：指定 flowId 时必须存在、未删除且绑定该表单；
   * 未指定时表单须恰好绑定一个流程（多个时要求明确选择，0 个时不可提交）。
   */
  private async selectFlowForSubmit(formId: number, rawFlowId: unknown): Promise<FlowDef> {
    if (rawFlowId !== undefined && rawFlowId !== null && rawFlowId !== '') {
      const flowId = typeof rawFlowId === 'number' ? rawFlowId : Number(rawFlowId);
      if (!Number.isInteger(flowId) || flowId <= 0) {
        throw new ApiError(400, '所选流程不存在或已删除');
      }
      const flow = await this.FlowDef.findOne({ id: flowId });
      if (!flow || flow.isDeleted) {
        throw new ApiError(400, '所选流程不存在或已删除');
      }
      if (Number(flow.formId) !== formId) {
        throw new ApiError(400, '所选流程未绑定到该表单');
      }
      return flow;
    }
    const boundFlows = (await this.FlowDef.find().order('id', 'asc')).filter(
      (flow) => !flow.isDeleted && flow.formId !== null && flow.formId !== undefined && Number(flow.formId) === formId,
    );
    if (boundFlows.length === 0) {
      throw new ApiError(400, '该表单未绑定流程，无法提交审批');
    }
    if (boundFlows.length > 1) {
      throw new ApiError(400, '该表单绑定了多个流程，请选择要提交的流程');
    }
    return boundFlows[0];
  }

  /**
   * 提交时解析审批人与连线抄送（v3）：指定角色 → 该角色下所有启用用户；指定组织 → 所选部门直属启用成员（不含子部门）；
   * 部门负责人 → 发起人所属部门负责人；发起人自选 → 绑定了表单用户字段时取提交时字段值，否则取提交入参 approverSelections[nodeId]。
   * 解析结果写入实例快照（审批人统一为指定成员 user；连线抄送统一为 user 快照）。
   * 任一审批节点无法解析（缺失负责人 / 未选人 / 绑定字段为空 / 用户停用 / 角色无启用用户 / 所选部门无启用直属成员）时阻断提交并给出明确提示。
   */
  private async resolveApproversForSubmit(
    definition: FlowDefinition,
    rawSelections: unknown,
    recordContext: { fields: FormField[]; record: FormRecordItem },
    initiator: SysUser,
  ): Promise<FlowDefinition> {
    const selections = parseApproverSelections(rawSelections);
    const nodes: FlowNode[] = [];
    for (const node of definition.nodes) {
      if (node.type === 'approval') {
        const userIds = await this.resolveNodeApprovers(node, selections[node.id], initiator, recordContext);
        nodes.push({ ...node, approver: { type: 'user', userIds } });
        continue;
      }
      nodes.push(node);
    }
    const edges: FlowEdge[] = [];
    for (const edge of definition.edges) {
      const resolvedCc = edge.cc ? await this.resolveEdgeCc(edge) : null;
      const nextEdge: FlowEdge = {
        id: edge.id,
        sourceNodeId: edge.sourceNodeId,
        targetNodeId: edge.targetNodeId,
      };
      if (edge.sourceAnchor) {
        nextEdge.sourceAnchor = edge.sourceAnchor;
      }
      if (edge.targetAnchor) {
        nextEdge.targetAnchor = edge.targetAnchor;
      }
      if (edge.button) {
        nextEdge.button = edge.button;
      }
      if (resolvedCc) {
        nextEdge.cc = resolvedCc;
      }
      edges.push(nextEdge);
    }
    return { version: FLOW_DSL_VERSION, nodes, edges };
  }

  /**
   * 连线抄送解析（不阻塞）：写入实例快照的抄送统一为指定成员（user）。
   * - 指定成员 → 其中存在且启用的用户（已停用/不存在的成员跳过，不阻断流转）；
   * - 指定角色 → 角色下所有启用用户（角色不存在视为配置失效，阻断提交）；无启用用户时为空（不生成记录）；
   * - 指定组织 → 所选部门直属启用成员（不含子部门；部门不存在视为配置失效，阻断提交）；无启用成员时为空。
   */
  private async resolveEdgeCc(edge: FlowEdge): Promise<CcConfig | null> {
    const cc = edge.cc;
    if (!cc) {
      return null;
    }
    if (cc.type === 'dept') {
      await this.assertDeptsExist(cc.deptIds, `连线「${edge.id}」的抄送`);
      const userIds = await this.enabledDirectMemberIdsOfDepts(cc.deptIds);
      return userIds.length > 0 ? { type: 'user', userIds } : null;
    }
    if (cc.type === 'role') {
      for (const roleId of cc.roleIds) {
        const role = await this.SysRole.findOne({ id: roleId });
        if (!role || role.isDeleted) {
          throw new ApiError(400, `连线「${edge.id}」的抄送角色不存在：${roleId}`);
        }
      }
      const userIds = await this.enabledUsersOfExistingRoles(cc.roleIds);
      return userIds.length > 0 ? { type: 'user', userIds } : null;
    }
    const users = await SysUser.find();
    const byId = new Map(users.map((item) => [Number(item.id), item]));
    const result: number[] = [];
    for (const userId of cc.userIds) {
      const found = byId.get(Number(userId));
      if (found && !found.isDeleted && found.status === 'enabled' && !result.includes(Number(userId))) {
        result.push(Number(userId));
      }
    }
    return result.length > 0 ? { type: 'user', userIds: result } : null;
  }

  private async resolveNodeApprovers(
    node: FlowApprovalNode,
    selectedIds: number[] | undefined,
    initiator: SysUser,
    recordContext?: { fields: FormField[]; record: FormRecordItem },
  ): Promise<number[]> {
    switch (node.approver.type) {
      case 'user':
        return this.assertEnabledUsers(node, node.approver.userIds);
      case 'role': {
        const enabled = await this.enabledUsersOfRoles(node);
        if (enabled.length === 0) {
          throw new ApiError(400, `审批节点「${node.name}」的角色下没有启用的用户`);
        }
        return enabled;
      }
      case 'dept': {
        await this.assertDeptsExist(node.approver.deptIds, `审批节点「${node.name}」的`);
        const enabled = await this.enabledDirectMemberIdsOfDepts(node.approver.deptIds);
        if (enabled.length === 0) {
          throw new ApiError(400, `审批节点「${node.name}」的所选部门下没有启用的直属成员`);
        }
        return enabled;
      }
      case 'deptLeader': {
        const leaderId = await this.resolveDeptLeader(node, initiator);
        return [leaderId];
      }
      case 'initiatorSelect': {
        const initiatorField = node.approver.initiatorField;
        if (initiatorField) {
          if (!recordContext) {
            throw new ApiError(400, `审批节点「${node.name}」绑定的表单字段无法解析：${initiatorField}`);
          }
          const ids = this.boundInitiatorFieldIds(node, initiatorField, recordContext);
          if (ids.length === 0) {
            const field = recordContext.fields.find((item) => item.name === initiatorField);
            const label = field?.label ?? initiatorField;
            throw new ApiError(400, `审批节点「${node.name}」绑定的表单字段「${label}」为空，请选择审批人`);
          }
          return this.assertEnabledUsers(node, ids);
        }
        if (!selectedIds || selectedIds.length === 0) {
          throw new ApiError(400, `审批节点「${node.name}」为发起人自选，请选择审批人`);
        }
        return this.assertEnabledUsers(node, selectedIds);
      }
      default:
        throw new ApiError(400, `审批节点「${node.name}」的审批人配置无效`);
    }
  }

  /** 从提交时记录中读取绑定用户字段的审批人 ID（单选取单值，多选展开全部并去重） */
  private boundInitiatorFieldIds(
    node: FlowApprovalNode,
    fieldName: string,
    recordContext: { fields: FormField[]; record: FormRecordItem },
  ): number[] {
    const field = recordContext.fields.find((item) => item.name === fieldName);
    if (!field || field.type !== 'userPicker') {
      throw new ApiError(400, `审批节点「${node.name}」绑定的表单字段不存在或不是用户弹窗选择器：${fieldName}`);
    }
    const raw = recordContext.record[field.name];
    const ids: number[] = [];
    const pushId = (value: unknown): void => {
      if (value === null || value === undefined || value === '') return;
      const id = Number(value);
      if (Number.isInteger(id) && id > 0 && !ids.includes(id)) {
        ids.push(id);
      }
    };
    if (field.multiple === true) {
      if (Array.isArray(raw)) {
        for (const item of raw) {
          pushId(item);
        }
      }
      return ids;
    }
    pushId(raw);
    return ids;
  }

  /** 校验用户 id 均存在且启用（保持入参顺序并去重） */
  private async assertEnabledUsers(node: FlowApprovalNode, userIds: number[]): Promise<number[]> {
    const users = await SysUser.find();
    const byId = new Map(users.map((item) => [Number(item.id), item]));
    const result: number[] = [];
    for (const userId of userIds) {
      const found = byId.get(Number(userId));
      if (!found || found.isDeleted || found.status !== 'enabled') {
        throw new ApiError(400, `审批节点「${node.name}」的审批人不存在或已停用：${userId}`);
      }
      if (!result.includes(Number(userId))) {
        result.push(Number(userId));
      }
    }
    return result;
  }

  /** 指定角色 → 拥有任一该角色且启用的用户（按用户-角色关联 id 升序） */
  private async enabledUsersOfRoles(node: FlowApprovalNode): Promise<number[]> {
    if (node.approver.type !== 'role') {
      return [];
    }
    return this.enabledUsersOfRoleIds(node.approver.roleIds, `审批节点「${node.name}」`);
  }

  /** 角色 id 列表 → 拥有任一角色且启用的用户（角色不存在报错；审批节点与旧版抄送节点共用） */
  private async enabledUsersOfRoleIds(roleIdsInput: number[], nodePrefix: string): Promise<number[]> {
    for (const roleId of roleIdsInput) {
      const role = await this.SysRole.findOne({ id: roleId });
      if (!role || role.isDeleted) {
        throw new ApiError(400, `${nodePrefix}的角色不存在：${roleId}`);
      }
    }
    return this.enabledUsersOfExistingRoles(roleIdsInput);
  }

  /** 给定角色 id 列表 → 拥有任一角色且启用的用户（按用户-角色关联 id 升序） */
  private async enabledUsersOfExistingRoles(roleIdsInput: number[]): Promise<number[]> {
    const roleIds = roleIdsInput.map((roleId) => Number(roleId));
    const links = (await this.SysUserRole.find())
      .filter((link) => roleIds.includes(Number(link.roleId)))
      .sort((a, b) => Number(a.id) - Number(b.id));
    return this.enabledUsersOfLinks(links);
  }

  /** 校验部门 id 均存在（不存在视为配置失效：审批/抄送节点与连线共用） */
  private async assertDeptsExist(deptIdsInput: number[], prefix: string): Promise<void> {
    for (const deptId of deptIdsInput) {
      const dept = await this.SysDept.findOne({ id: deptId });
      if (!dept || dept.isDeleted) {
        throw new ApiError(400, `${prefix}部门不存在：${deptId}`);
      }
    }
  }

  /** 给定部门 id 列表 → 直属启用成员（不含子部门；按用户-部门关联 id 升序并去重） */
  private async enabledDirectMemberIdsOfDepts(deptIdsInput: number[]): Promise<number[]> {
    const deptIds = deptIdsInput.map((deptId) => Number(deptId));
    const links = (await this.SysUserDept.find())
      .filter((link) => deptIds.includes(Number(link.deptId)))
      .sort((a, b) => Number(a.id) - Number(b.id));
    return this.enabledUsersOfLinks(links);
  }

  /** 用户关联行（用户-角色 / 用户-部门）→ 对应启用用户 id 列表（按关联行顺序去重） */
  private async enabledUsersOfLinks(links: Array<{ userId: bigint | number | null }>): Promise<number[]> {
    const users = await SysUser.find();
    const byId = new Map(users.map((item) => [Number(item.id), item]));
    const result: number[] = [];
    for (const link of links) {
      const userId = Number(link.userId);
      const user = byId.get(userId);
      if (user && !user.isDeleted && user.status === 'enabled' && !result.includes(userId)) {
        result.push(userId);
      }
    }
    return result;
  }

  /** 发起人所属部门的负责人（部门缺失 / 未设置负责人 / 负责人停用时阻断提交并提示） */
  private async resolveDeptLeader(node: FlowApprovalNode, initiator: SysUser): Promise<number> {
    const deptId = initiator.deptId === null || initiator.deptId === undefined ? null : Number(initiator.deptId);
    if (deptId === null) {
      throw new ApiError(400, `发起人未归属部门，无法确定审批节点「${node.name}」的部门负责人`);
    }
    const dept = await this.SysDept.findOne({ id: deptId });
    if (!dept || dept.isDeleted) {
      throw new ApiError(400, `发起人所属部门不存在，无法确定审批节点「${node.name}」的部门负责人`);
    }
    // 优先从部门-负责人关系表取首位未软删且启用的负责人（软删视同不存在，多负责人时自动顺延）
    const leaderRows = rawQueryRows(
      await rawQuery(
        SysDeptLeader,
        `SELECT u.id AS user_id FROM \`sys_dept_leader\` dl
         JOIN \`sys_user\` u ON u.id = dl.user_id AND u.is_deleted = 0 AND u.status = 'enabled'
         WHERE dl.dept_id = ? ORDER BY dl.user_id ASC LIMIT 1`,
        [deptId],
      ),
    );
    if (leaderRows.length > 0) {
      return Number(leaderRows[0].user_id);
    }
    const relationRows = rawQueryRows(
      await rawQuery(SysDeptLeader, 'SELECT id FROM `sys_dept_leader` WHERE dept_id = ? LIMIT 1', [deptId]),
    );
    if (relationRows.length === 0) {
      // 无关系表记录时回退旧 leader_id
      if (dept.leaderId === null || dept.leaderId === undefined) {
        throw new ApiError(400, `发起人所在部门未设置负责人，无法确定审批节点「${node.name}」的部门负责人`);
      }
      const leader = await SysUser.findOne({ id: Number(dept.leaderId) });
      if (leader && !leader.isDeleted && leader.status === 'enabled') {
        return Number(leader.id);
      }
    }
    throw new ApiError(400, `发起人所在部门的负责人不存在或已停用，无法确定审批节点「${node.name}」的部门负责人`);
  }

  /** 为审批节点的每位审批人创建一条待办任务（该节点每次到达取当前最大轮次 + 1 为本轮次） */
  private async createTasksForNode(instanceId: number, node: FlowApprovalNode): Promise<void> {
    const round = await this.nextRoundForNode(instanceId, node.id);
    for (const userId of approverUserIdsOf(node)) {
      await this.FlowTask.create({
        instanceId,
        nodeId: node.id,
        nodeName: node.name,
        assigneeId: userId,
        status: 'pending',
        round,
        comment: null,
        completedAt: null,
      });
    }
  }

  /** 任务 / 审批记录已持久化的轮次（旧数据无轮次时为 null，由详情读侧推导补齐） */
  private persistedRoundOf(row: FlowTask | FlowApprovalRecord): number | null {
    const raw = row.round;
    if (raw === null || raw === undefined) {
      return null;
    }
    const value = Number(raw);
    return Number.isInteger(value) && value > 0 ? value : null;
  }

  /**
   * 该节点当前轮次：持久化轮次优先；旧实例（任务 / 记录 round 为 NULL）回退按路由与任务顺序推导的最大轮次
   * （与详情读侧 resolveRounds、撤回审批校验口径一致）；无任务且无记录时返回 null。
   */
  private async currentRoundForNode(instanceId: number, nodeId: string | null): Promise<number | null> {
    if (!nodeId) {
      return null;
    }
    const rows = await this.FlowTask.find({ instanceId, nodeId });
    const recordRows = await this.FlowApprovalRecord.find({ instanceId, nodeId });
    let max: number | null = null;
    for (const row of [...rows, ...recordRows]) {
      const value = this.persistedRoundOf(row);
      if (value !== null && (max === null || value > max)) {
        max = value;
      }
    }
    if (max !== null) {
      return max;
    }
    if (rows.length === 0 && recordRows.length === 0) {
      return null;
    }
    const instance = await this.FlowInstance.findOne({ id: instanceId });
    if (!instance) {
      return null;
    }
    const definition = readStoredDefinition(instance.definition);
    const records = await this.FlowApprovalRecord.find({ instanceId });
    const taskRows = await this.FlowTask.find({ instanceId });
    const routeRows = await this.FlowRoute.find({ instanceId });
    const roundView = this.resolveRounds(definition, instance, records, taskRows, routeRows, new Map());
    let derived: number | null = null;
    for (const task of taskRows) {
      if (task.nodeId !== nodeId) continue;
      const value = roundView.taskRounds.get(Number(task.id));
      if (value !== undefined && (derived === null || value > derived)) {
        derived = value;
      }
    }
    for (const record of records) {
      if (record.nodeId !== nodeId) continue;
      const value = roundView.recordRounds.get(Number(record.id));
      if (value !== undefined && (derived === null || value > derived)) {
        derived = value;
      }
    }
    return derived;
  }

  /** 进入审批节点生成待办时的轮次：该节点当前最大轮次 + 1（首次到达为第 1 轮） */
  private async nextRoundForNode(instanceId: number, nodeId: string): Promise<number> {
    const max = await this.currentRoundForNode(instanceId, nodeId);
    return (max ?? 0) + 1;
  }

  /** 为经过的抄送节点的每位抄送人创建一条抄送记录（旧版在途快照兼容；不生成任务，不阻塞流转） */
  private async createCcRecordsForNodes(instanceId: number, ccNodes: FlowCcNode[]): Promise<void> {
    for (const node of ccNodes) {
      for (const userId of ccRecipientUserIdsOf(node)) {
        await this.FlowCcRecord.create({
          instanceId,
          nodeId: node.id,
          nodeName: node.name,
          recipientId: userId,
        });
      }
    }
  }

  /** 为沿 v3 连线流转时的抄送人创建抄送记录（nodeId/nodeName 取连线起点节点快照；不生成任务，不阻塞流转） */
  private async createCcRecordsForEdge(instanceId: number, definition: FlowDefinition, edge: FlowEdge): Promise<void> {
    const cc = edge.cc;
    if (!cc || cc.type !== 'user' || cc.userIds.length === 0) {
      return;
    }
    const source = findNode(definition, edge.sourceNodeId);
    const nodeId = source?.id ?? edge.sourceNodeId;
    const nodeName = source?.name ?? edge.sourceNodeId;
    for (const userId of cc.userIds) {
      await this.FlowCcRecord.create({ instanceId, nodeId, nodeName, recipientId: userId });
    }
  }

  /** 回写业务记录的系统列 flow_status / flow_instance_id（只改这两列，不动业务字段与更新时间） */
  private async writeRecordFlowState(
    tableName: string,
    recordId: number,
    flowStatus: string,
    flowInstanceId: number | null,
  ): Promise<void> {
    await rawQuery(
      this.FormDef,
      `UPDATE ${quoteIdentifier(tableName)} SET \`flow_status\` = ?, \`flow_instance_id\` = ? WHERE id = ? AND is_deleted = 0`,
      [flowStatus, flowInstanceId, recordId],
    );
  }

  /**
   * 旧版快照：沿连线前进到下一个审批节点或结束节点：
   * - 审批 / 开始 / 抄送节点：取唯一出线；
   * - 条件分支节点：按定义中出线顺序依次求值结构化条件（记录字段值），首个命中即选中；
   *   无命中走默认分支（无条件的出线）；命中的出线记入 routes 供进度展示实际路径；
   * - 支持连续多个条件分支与抄送节点：途经的抄送节点收集到 ccNodes（生成抄送记录后继续流转，不阻塞）。
   */
  private resolveNextNode(
    definition: LegacyFlowDefinition,
    fromNodeId: string,
    recordValues: Record<string, unknown>,
    preferredEdgeId: string | null = null,
  ): {
    next: FlowApprovalNode | FlowEndNode;
    routes: Array<{ nodeId: string; edgeId: string; targetNodeId: string }>;
    ccNodes: FlowCcNode[];
  } {
    const nodeById = new Map(definition.nodes.map((node) => [node.id, node]));
    const routes: Array<{ nodeId: string; edgeId: string; targetNodeId: string }> = [];
    const ccNodes: FlowCcNode[] = [];
    const originId = fromNodeId;
    let currentId = fromNodeId;
    for (let step = 0; step <= definition.nodes.length; step += 1) {
      const current = nodeById.get(currentId);
      const outgoing = definition.edges.filter((edge) => edge.sourceNodeId === currentId && !isReturnEdge(edge));
      if (!current || outgoing.length === 0) {
        throw new ApiError(400, '流程定义无效：无法流转到下一节点');
      }
      let edge: LegacyFlowEdge | undefined;
      if (current.type === 'condition') {
        const defaultEdge = outgoing.find((item) => !item.condition);
        edge =
          outgoing.find((item) => item.condition && evaluateCondition(item.condition, recordValues)) ?? defaultEdge;
        if (!edge) {
          throw new ApiError(400, `条件分支节点「${current.name}」缺少默认分支`);
        }
        routes.push({ nodeId: current.id, edgeId: edge.id, targetNodeId: edge.targetNodeId });
      } else if (current.type === 'approval' && currentId === originId && preferredEdgeId !== null) {
        // 人工分支：沿所点按钮绑定的出线流转
        edge = outgoing.find((item) => item.id === preferredEdgeId);
        if (!edge) {
          throw new ApiError(400, '审批按钮不合法：所选按钮不对应本节点的出线');
        }
        if (edge.condition) {
          throw new ApiError(400, '流程定义无效：仅条件分支节点的出线可以配置条件');
        }
      } else {
        edge = outgoing[0];
        if (edge.condition) {
          throw new ApiError(400, '流程定义无效：仅条件分支节点的出线可以配置条件');
        }
      }
      const target = nodeById.get(edge.targetNodeId);
      if (!target) {
        throw new ApiError(400, '流程定义无效：连线终点节点不存在');
      }
      if (target.type === 'end') {
        return { next: target, routes, ccNodes };
      }
      if (target.type === 'approval') {
        return { next: target, routes, ccNodes };
      }
      if (target.type === 'cc') {
        ccNodes.push(target);
        currentId = target.id;
        continue;
      }
      if (target.type === 'condition') {
        currentId = target.id;
        continue;
      }
      throw new ApiError(400, '流程定义无效：无法流转到开始节点');
    }
    throw new ApiError(400, '流程定义无效：存在环路');
  }

  /** 记录条件分支命中的出线路由（流程详情据此展示实际走过的路径） */
  private async recordRoutes(
    instanceId: number,
    routes: Array<{ nodeId: string; edgeId: string; targetNodeId: string }>,
  ): Promise<void> {
    for (const route of routes) {
      await this.FlowRoute.create({
        instanceId,
        nodeId: route.nodeId,
        edgeId: route.edgeId,
        targetNodeId: route.targetNodeId,
      });
    }
  }

  /**
   * 旧版快照进度：沿实际路径（开始时为未确定部分沿唯一/已记录出线前进）展示节点状态：
   * - running：开始与已通过的节点为 done，当前审批节点为 current，其余为 pending；
   * - approved：路径节点全部为 done；
   * - rejected / withdrawn：开始节点、曾被同意过的节点与已到达过的抄送节点为 done，其余为 pending；
   * 条件分支未命中的分支节点不在进度中展示（进度只展示实际路径）。
   */
  private buildProgress(
    definition: LegacyFlowDefinition,
    status: FlowInstanceStatus,
    currentNodeId: string | null,
    routes: FlowRoute[],
    approvedNodeIds: Set<string> = new Set(),
    ccDoneNodeIds: Set<string> = new Set(),
  ): FlowProgressItem[] {
    const nodeById = new Map(definition.nodes.map((node) => [node.id, node]));
    const routeByNode = new Map<string, FlowRoute>();
    for (const route of routes) {
      if (!routeByNode.has(route.nodeId)) {
        routeByNode.set(route.nodeId, route);
      }
    }
    const path: StoredFlowNode[] = [];
    const visited = new Set<string>();
    let current: StoredFlowNode | undefined = findStartNode(definition);
    while (current && !visited.has(current.id)) {
      const node = current as StoredFlowNode;
      visited.add(node.id);
      path.push(node);
      if (node.type === 'end') {
        break;
      }
      let nextId: string | undefined;
      if (node.type === 'condition') {
        // 尚未求值的后续条件分支：无法确定后续路径，到该节点为止
        nextId = routeByNode.get(node.id)?.targetNodeId;
      } else {
        // 人工分支（多条普通出线）按实际所走出线记录；其余取唯一出线
        nextId =
          routeByNode.get(node.id)?.targetNodeId ??
          definition.edges.find((edge) => edge.sourceNodeId === node.id && !isReturnEdge(edge))?.targetNodeId;
      }
      current = nextId ? nodeById.get(nextId) : undefined;
    }
    let currentSeen = false;
    return path.map((node) => {
      let nodeStatus: 'done' | 'current' | 'pending';
      if (status === 'approved') {
        nodeStatus = 'done';
      } else if (status === 'running') {
        if (node.id === currentNodeId) {
          nodeStatus = 'current';
          currentSeen = true;
        } else if (!currentSeen) {
          nodeStatus = 'done';
        } else {
          nodeStatus = 'pending';
        }
      } else {
        // rejected / withdrawn：开始节点、曾通过的节点与已抄送过的节点为 done，其余为 pending
        nodeStatus =
          node.type === 'start' || approvedNodeIds.has(node.id) || (node.type === 'cc' && ccDoneNodeIds.has(node.id))
            ? 'done'
            : 'pending';
      }
      return {
        nodeId: node.id,
        nodeName: node.name,
        nodeType: node.type,
        status: nodeStatus,
        multiMode: node.type === 'approval' ? multiModeOf(node) : null,
      };
    });
  }

  /**
   * 审批记录步骤条节点预览（#90）：只读预解析，任何解析失败都降级为说明文案，绝不让详情接口报错。
   * 节点范围与进度一致（主路径）；只为未来节点（pending）预解析审批人——当前节点用任务列表、已完成节点用审批历史。
   */
  private async buildNodePreviews(instance: FlowInstance, progress: FlowProgressItem[]): Promise<FlowNodePreview[]> {
    const definition = await this.previewDefinitionOf(instance);
    if (!definition) {
      return [];
    }
    const nodeById = new Map(definition.nodes.map((node) => [node.id, node]));
    const previews: FlowNodePreview[] = [];
    for (const item of progress) {
      const outEdges = definition.edges.filter((edge) => edge.sourceNodeId === item.nodeId);
      const next = outEdges.length > 0 ? nodeById.get(outEdges[0].targetNodeId) : undefined;
      const preview: FlowNodePreview = {
        nodeId: item.nodeId,
        outEdgeCount: outEdges.length,
        nextNodeId: next?.id ?? null,
        nextNodeName: next?.name ?? null,
        approverSource: null,
        sourceNames: [],
        approvers: [],
        unresolvedReason: null,
      };
      const node = nodeById.get(item.nodeId);
      if (node && node.type === 'approval' && item.status === 'pending') {
        await this.fillApproverPreview(preview, node, Number(instance.initiatorId));
      }
      previews.push(preview);
    }
    return previews;
  }

  /**
   * 预览用流程定义：当前已发布的 v3 定义优先（流程改过后未来节点预览随之更新），定义缺失 / 不合法时回退实例快照；
   * 两者都不是可用的 v3 定义（旧版在途实例）时返回 null（不预览）。
   */
  private async previewDefinitionOf(instance: FlowInstance): Promise<FlowDefinition | null> {
    const candidates: unknown[] = [];
    const flow = await this.FlowDef.findOne({ id: Number(instance.flowId) });
    if (flow && !flow.isDeleted) {
      candidates.push(flow.definition);
    }
    candidates.push(instance.definition);
    for (const raw of candidates) {
      const stored = readStoredDefinition(raw);
      if (!isV3FlowDefinition(stored)) {
        continue;
      }
      try {
        return normalizeFlowDefinition(stored);
      } catch {
        // 定义已不合法（如旧数据缺字段）：回退下一个候选
      }
    }
    return null;
  }

  /** 未来节点审批人预解析：按来源类型标注，角色/指定组织展开为来源名称与启用成员名单，发起人自选标注「提交时指定」 */
  private async fillApproverPreview(
    preview: FlowNodePreview,
    node: FlowApprovalNode,
    initiatorId: number,
  ): Promise<void> {
    const approver = node.approver;
    preview.approverSource = approver.type;
    if (approver.type === 'initiatorSelect') {
      preview.unresolvedReason = '提交时指定';
      return;
    }
    if (approver.type === 'role') {
      preview.sourceNames = await this.roleNamesOf(approver.roleIds);
    }
    if (approver.type === 'dept') {
      preview.sourceNames = await this.deptNamesOf(approver.deptIds);
    }
    try {
      const initiator = await SysUser.findOne({ id: initiatorId });
      if (!initiator || initiator.isDeleted) {
        throw new ApiError(400, '发起人不存在，无法预解析审批人');
      }
      const userIds = await this.resolveNodeApprovers(node, undefined, initiator);
      const names = await this.loadUserNames(userIds);
      preview.approvers = userIds.map((userId) => ({ userId, name: names.get(userId) ?? `#${userId}` }));
    } catch (error) {
      preview.approvers = [];
      preview.unresolvedReason = error instanceof ApiError ? error.message : '审批人待流转时确定';
    }
  }

  /** 角色 id 列表 → 角色名（缺失的角色跳过；只读预览不抛错） */
  private async roleNamesOf(roleIds: number[]): Promise<string[]> {
    const names: string[] = [];
    for (const roleId of roleIds) {
      const role = await this.SysRole.findOne({ id: Number(roleId) });
      if (role && !role.isDeleted) {
        names.push(role.name);
      }
    }
    return names;
  }

  /** 部门 id 列表 → 部门名（缺失的部门跳过；只读预览不抛错） */
  private async deptNamesOf(deptIds: number[]): Promise<string[]> {
    const names: string[] = [];
    for (const deptId of deptIds) {
      const dept = await this.SysDept.findOne({ id: Number(deptId) });
      if (dept && !dept.isDeleted) {
        names.push(dept.name);
      }
    }
    return names;
  }

  /**
   * v3 进度：按已记录路由回放当前活动路径（回到更早节点重新审批会回退截断，历史保留在审批历史中），
   * 审批中实例从当前节点沿定义中首条出线向后预览待处理节点（遇到已访问节点或结束节点停止）；
   * - running：当前节点之前（含已通过节点）为 done，当前节点为 current，预览后续节点为 pending；
   * - approved：活动路径节点全部为 done；
   * - rejected / withdrawn：开始节点与曾被同意的节点为 done，其余为 pending。
   */
  private buildV3Progress(
    definition: FlowDefinition,
    status: FlowInstanceStatus,
    currentNodeId: string | null,
    routes: FlowRoute[],
    approvedNodeIds: Set<string> = new Set(),
  ): FlowProgressItem[] {
    const nodeById = new Map(definition.nodes.map((node) => [node.id, node]));
    const sortedRoutes = [...routes].sort((a, b) => Number(a.id) - Number(b.id));
    const stackIds = activeNodePathOf(
      definition,
      sortedRoutes.map((route) => ({ targetNodeId: route.targetNodeId })),
    );
    const pathNodes: FlowNode[] = [];
    for (const id of stackIds) {
      const node = nodeById.get(id);
      if (node) {
        pathNodes.push(node);
      }
    }
    if (status === 'running') {
      const visited = new Set(pathNodes.map((node) => node.id));
      let tail = pathNodes[pathNodes.length - 1];
      while (tail && tail.type !== 'end') {
        const nextEdge = definition.edges.find((edge) => edge.sourceNodeId === tail!.id);
        if (!nextEdge) {
          break;
        }
        const next = nodeById.get(nextEdge.targetNodeId);
        if (!next || visited.has(next.id)) {
          break;
        }
        pathNodes.push(next);
        visited.add(next.id);
        tail = next;
      }
    }
    let currentIndex = pathNodes.findIndex((node) => node.id === currentNodeId);
    if (status === 'running' && currentIndex < 0) {
      const current = nodeById.get(currentNodeId ?? '');
      if (current) {
        pathNodes.push(current);
        currentIndex = pathNodes.length - 1;
      }
    }
    return pathNodes.map((node, index) => {
      let nodeStatus: 'done' | 'current' | 'pending';
      if (status === 'approved') {
        nodeStatus = 'done';
      } else if (status === 'running') {
        nodeStatus = index < currentIndex ? 'done' : index === currentIndex ? 'current' : 'pending';
      } else {
        nodeStatus = node.type === 'start' || approvedNodeIds.has(node.id) ? 'done' : 'pending';
      }
      return {
        nodeId: node.id,
        nodeName: node.name,
        nodeType: node.type,
        status: nodeStatus,
        multiMode: node.type === 'approval' ? multiModeOf(node) : null,
      };
    });
  }

  private async toInstanceItem(instance: FlowInstance): Promise<FlowInstanceItem> {
    const userNames = await this.loadUserNames([Number(instance.initiatorId)]);
    return this.instanceToItem(instance, userNames);
  }

  private instanceToItem(
    instance: FlowInstance,
    userNames: Map<number, string>,
    storedDefinition?: StoredFlowDefinition,
  ): FlowInstanceItem {
    const definition = storedDefinition ?? readStoredDefinition(instance.definition);
    const currentNode = findNode(definition, instance.currentNodeId ?? null);
    return {
      id: Number(instance.id),
      flowId: Number(instance.flowId),
      flowName: instance.flowName,
      formId: Number(instance.formId),
      formName: instance.formName,
      recordId: Number(instance.recordId),
      recordTitle: instance.recordTitle,
      status: instance.status,
      currentNodeId: instance.currentNodeId ?? null,
      currentNodeName: currentNode?.name ?? null,
      initiatorId: Number(instance.initiatorId),
      initiatorName: userNames.get(Number(instance.initiatorId)) ?? null,
      startedAt: formatDateTime(instance.startedAt),
      finishedAt: formatDateTime(instance.finishedAt),
    };
  }

  /** 按实例 ID 集合分批 IN 批量查询流程实例（每批 ≤500，只取映射所需列，绝不拉 definition JSON 快照） */
  private async loadFlowInstancesByIds(instanceIds: number[]): Promise<Map<number, FlowInstance>> {
    const uniqueIds = [...new Set(instanceIds.filter((id) => Number.isInteger(id) && id > 0))];
    const map = new Map<number, FlowInstance>();
    for (let index = 0; index < uniqueIds.length; index += 500) {
      const chunk = uniqueIds.slice(index, index + 500);
      const placeholders = chunk.map(() => '?').join(', ');
      const rows = rawQueryRows(
        await rawQuery(
          this.FlowInstance,
          `SELECT id, status, current_node_id, flow_id, flow_name, form_id, form_name, record_id, record_title, initiator_id, started_at
           FROM \`flow_instance\` WHERE id IN (${placeholders})`,
          chunk,
        ),
      );
      for (const row of rows) {
        map.set(Number(row.id), {
          id: row.id as FlowInstance['id'],
          status: row.status as FlowInstance['status'],
          currentNodeId: (row.current_node_id as FlowInstance['currentNodeId']) ?? null,
          flowId: row.flow_id as FlowInstance['flowId'],
          flowName: String(row.flow_name ?? ''),
          formId: row.form_id as FlowInstance['formId'],
          formName: String(row.form_name ?? ''),
          recordId: row.record_id as FlowInstance['recordId'],
          recordTitle: String(row.record_title ?? ''),
          initiatorId: row.initiator_id as FlowInstance['initiatorId'],
          startedAt: row.started_at as FlowInstance['startedAt'],
        } as FlowInstance);
      }
    }
    return map;
  }

  /** 按给定 userIds 分批（每批 ≤500）IN 精确查询姓名（空 ID 集合直接返回空 Map，不查库） */
  private async loadUserNames(userIds: Iterable<number>): Promise<Map<number, string>> {
    const uniqueIds = [...new Set([...userIds].filter((id) => Number.isInteger(id) && id > 0))];
    const names = new Map<number, string>();
    for (let index = 0; index < uniqueIds.length; index += 500) {
      const chunk = uniqueIds.slice(index, index + 500);
      const placeholders = chunk.map(() => '?').join(', ');
      const rows = rawQueryRows(
        await rawQuery(SysUser, `SELECT id, name FROM \`sys_user\` WHERE id IN (${placeholders})`, chunk),
      );
      for (const row of rows) names.set(Number(row.id), String(row.name));
    }
    return names;
  }
}
