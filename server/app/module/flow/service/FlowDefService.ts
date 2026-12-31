import { AccessLevel, Inject, SingletonProto } from 'egg';
import { ApiError } from '../../../lib/api_response.ts';
import { paginate, parseBatchDeleteIds, type ListPage, type ListQuery } from '../../../lib/list_query.ts';
import { parseTableSort, sortTableItems, type TableSortInput } from '../../../lib/table_sort.ts';
import { SysUser } from '../../auth/model/SysUser.ts';
import { SysDept } from '../../dept/model/SysDept.ts';
import { DeptService, type BasicDeptTreeNode } from '../../dept/service/DeptService.ts';
import { SysRole } from '../../role/model/SysRole.ts';
import { FormDef } from '../../form/model/FormDef.ts';
import { FormService } from '../../form/service/FormService.ts';
import { formatDateTime } from '../../form/lib/time.ts';
import type { FormField } from '../../form/lib/schema.ts';
import {
  LEGACY_FLOW_MESSAGE,
  approverUserIdsOf,
  isLegacyFlowDefinition,
  isPlainObject,
  normalizeFlowDefinition,
  readStoredDefinition,
  type FlowDefinition,
  type FlowNode,
  type StoredFlowDefinition,
} from '../lib/flow-schema.ts';
import { FlowDef } from '../model/FlowDef.ts';

export interface FlowItem {
  id: number;
  name: string;
  /** 归属表单 id（formId 为流程的唯一归属）；null 表示已从表单解绑 */
  formId: number | null;
  formName: string | null;
  definition: StoredFlowDefinition;
  /** 是否为旧流程定义（非 v3 DSL，含抄送/条件节点/退回线或旧按钮配置），需按新模型重新设计 */
  legacy: boolean;
  /** 旧流程定义重设计提示（非旧定义为 null） */
  legacyMessage: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

/** 表单绑定流程候选项（表单设置中勾选绑定已有流程用） */
export interface FlowBindingItem {
  id: number;
  name: string;
  formId: number | null;
  formName: string | null;
}

/** 流程设计器候选项：未删除表单（含字段元数据，供条件分支配置） */
export interface FlowFormOption {
  id: number;
  name: string;
  fields: FormField[];
}

/** 流程设计器候选项：启用用户 */
export interface FlowUserOption {
  id: number;
  name: string;
}

/** 流程设计器候选项：角色 */
export interface FlowRoleOption {
  id: number;
  name: string;
}

/** 流程设计器候选项（表单含字段、启用用户、角色与部门树；审批按钮由连线定义，不再有独立流程按钮目录） */
export interface FlowDesignerOptions {
  forms: FlowFormOption[];
  users: FlowUserOption[];
  roles: FlowRoleOption[];
  /** 轻量部门树（供审批/抄送「指定组织」全局部门弹窗选择） */
  depts: BasicDeptTreeNode[];
}

/** 表单绑定的可用流程（表单运行时「提交审批」选择用；含发起人自选节点供运行时选人） */
export interface BoundFlowOption {
  id: number;
  name: string;
  initiatorSelectNodes: Array<{ nodeId: string; nodeName: string; initiatorField: string | null }>;
}

const MAX_FLOW_NAME_LENGTH = 64;

function parseFlowId(rawId: unknown): number {
  const id = typeof rawId === 'number' ? rawId : Number(rawId);
  if (!Number.isInteger(id) || id <= 0) {
    throw new ApiError(404, '流程不存在');
  }
  return id;
}

function parseFlowName(raw: unknown): string {
  if (typeof raw !== 'string' || raw.trim() === '') {
    throw new ApiError(400, '请输入流程名称');
  }
  const name = raw.trim();
  if (name.length > MAX_FLOW_NAME_LENGTH) {
    throw new ApiError(400, `流程名称不能超过 ${MAX_FLOW_NAME_LENGTH} 个字符`);
  }
  return name;
}

function parseFormIdValue(raw: unknown): number {
  if (raw === undefined || raw === null || raw === '') {
    throw new ApiError(400, '请选择绑定表单');
  }
  const id = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isInteger(id) || id <= 0) {
    throw new ApiError(400, '请选择绑定表单');
  }
  return id;
}

/**
 * 流程定义服务（流程设计）：CRUD + 保存校验（绑定表单、节点/连线结构、审批人存在且启用）。
 * 仅负责流程定义元数据；流程实例与审批由 FlowEngineService 负责。
 */
@SingletonProto({ accessLevel: AccessLevel.PUBLIC })
export class FlowDefService {
  @Inject()
  private readonly FlowDef: typeof FlowDef;

  @Inject()
  private readonly FormDef: typeof FormDef;

  @Inject()
  private readonly formService: FormService;

  @Inject()
  private readonly SysRole: typeof SysRole;

  @Inject()
  private readonly SysDept: typeof SysDept;

  @Inject()
  private readonly deptService: DeptService;

  /**
   * 流程设计列表（统一分页形状，排除已软删，默认 createdAt 倒序最新在前）：
   * `keyword` 按流程名称模糊搜索（忽略大小写与首尾空白）；`formId` 按绑定表单（数据源）筛选
   * （`formId` 为 null 不筛选）；支持白名单列排序，排序后再分页；未传分页参数按默认分页返回。
   */
  async listFlows(
    query: ListQuery,
    formId: number | null = null,
    sortInput: TableSortInput = {},
  ): Promise<ListPage<FlowItem>> {
    const sort = parseTableSort(sortInput, {
      fields: {
        id: '`flow_def`.`id`',
        name: '`flow_def`.`name`',
        createdAt: '`flow_def`.`created_at`',
        updatedAt: '`flow_def`.`updated_at`',
      },
      tiebreakers: ['`flow_def`.`id`'],
    });
    const keyword = query.keyword.toLowerCase();
    const flows = await this.FlowDef.find().order('id', 'asc');
    const formNames = await this.loadFormNames();
    const filtered = flows
      .filter((flow) => !flow.isDeleted)
      .filter((flow) => !keyword || flow.name.toLowerCase().includes(keyword))
      .filter((flow) => formId === null || Number(flow.formId) === formId);
    const items = filtered.map((flow) => this.toFlowItem(flow, formNames));
    const sorted = sortTableItems(items, sort, {
      id: (flow) => flow.id,
      name: (flow) => flow.name,
      createdAt: (flow) => flow.createdAt,
      updatedAt: (flow) => flow.updatedAt,
    });
    return paginate(sorted, query);
  }

  /** 流程定义详情（已软删视为不存在） */
  async getFlow(rawId: unknown): Promise<FlowItem> {
    const flow = await this.getActiveFlow(rawId);
    return this.toFlowItem(flow, await this.loadFormNames());
  }

  /** 设计器候选项：未删除表单列表（含字段元数据） */
  async listFormOptions(): Promise<FlowFormOption[]> {
    const forms = await this.FormDef.find().order('id', 'asc');
    return forms
      .filter((form) => !form.isDeleted)
      .map((form) => ({
        id: Number(form.id),
        name: form.name,
        fields: this.formService.toFormItem(form).fields,
      }));
  }

  /** 设计器候选项：未删除表单（含字段）、角色与部门树；users 保留兼容字段恒为空数组（设计器已改用远程用户选择器） */
  async listDesignerOptions(): Promise<FlowDesignerOptions> {
    const forms = await this.listFormOptions();
    const users: Array<{ id: number; name: string }> = [];
    const roles = (await this.SysRole.find().order('id', 'asc'))
      .filter((role) => !role.isDeleted)
      .map((role) => ({
        id: Number(role.id),
        name: role.name,
      }));
    const depts = await this.deptService.getBasicDeptTree();
    return { forms, users, roles, depts };
  }

  /** 表单绑定的可用流程（未删除且绑定该表单，按 id 升序）；表单不存在或已软删返回 404 */
  async listBoundFlows(rawFormId: unknown): Promise<BoundFlowOption[]> {
    const formId = typeof rawFormId === 'number' ? rawFormId : Number(rawFormId);
    if (!Number.isInteger(formId) || formId <= 0) {
      throw new ApiError(404, '表单不存在');
    }
    const form = await this.FormDef.findOne({ id: formId });
    if (!form || form.isDeleted) {
      throw new ApiError(404, '表单不存在');
    }
    const flows = await this.FlowDef.find().order('id', 'asc');
    return flows
      .filter(
        (flow) =>
          !flow.isDeleted &&
          flow.formId !== null &&
          flow.formId !== undefined &&
          Number(flow.formId) === Number(form.id),
      )
      .map((flow) => ({
        id: Number(flow.id),
        name: flow.name,
        initiatorSelectNodes: this.initiatorSelectNodesOf(this.definitionOf(flow)),
      }));
  }

  /** 表单设置「绑定流程」候选项：全部未删除流程及当前归属表单（按 id 升序）；表单不存在或已软删返回 404 */
  async listFlowsForBinding(rawFormId: unknown): Promise<FlowBindingItem[]> {
    await this.formService.getActiveForm(rawFormId);
    const flows = await this.FlowDef.find().order('id', 'asc');
    const formNames = await this.loadFormNames();
    return flows.filter((flow) => !flow.isDeleted).map((flow) => this.toBindingItem(flow, formNames));
  }

  /**
   * 保存表单绑定的流程（勾选已有流程 / 解绑）：flow_def.formId 为流程唯一归属。
   * flowIds 中的流程归属本表单（原本归属其它表单的流程改绑到本表单）；原本归属本表单但未勾选的流程解绑（formId 置空）。
   */
  async setFormBoundFlows(rawFormId: unknown, input: unknown): Promise<FlowBindingItem[]> {
    const form = await this.formService.getActiveForm(rawFormId);
    if (!isPlainObject(input)) {
      throw new ApiError(400, '绑定流程参数格式错误');
    }
    const rawIds = (input as Record<string, unknown>).flowIds;
    if (!Array.isArray(rawIds)) {
      throw new ApiError(400, 'flowIds 必须为流程 ID 数组');
    }
    const ids: number[] = [];
    for (const item of rawIds) {
      const id = typeof item === 'number' ? item : NaN;
      if (!Number.isInteger(id) || id <= 0) {
        throw new ApiError(400, '流程 ID 不合法');
      }
      if (!ids.includes(id)) {
        ids.push(id);
      }
    }
    const flows = await this.FlowDef.find().order('id', 'asc');
    const activeFlows = flows.filter((flow) => !flow.isDeleted);
    const activeIds = new Set(activeFlows.map((flow) => Number(flow.id)));
    for (const id of ids) {
      if (!activeIds.has(id)) {
        throw new ApiError(400, `流程不存在（ID：${id}）`);
      }
    }
    const formId = Number(form.id);
    const boundIds = new Set(ids);
    for (const flow of activeFlows) {
      const currentFormId = flow.formId === null || flow.formId === undefined ? null : Number(flow.formId);
      if (boundIds.has(Number(flow.id))) {
        if (currentFormId !== formId) {
          await this.FlowDef.update({ id: flow.id }, { formId });
        }
      } else if (currentFormId === formId) {
        await this.FlowDef.update({ id: flow.id }, { formId: null });
      }
    }
    return this.listFlowsForBinding(formId);
  }

  /** 流程定义中「发起人自选」审批节点列表（按定义中的节点顺序） */
  private initiatorSelectNodesOf(
    definition: StoredFlowDefinition,
  ): Array<{ nodeId: string; nodeName: string; initiatorField: string | null }> {
    return (definition.nodes ?? [])
      .filter((node) => node.type === 'approval' && node.approver?.type === 'initiatorSelect')
      .map((node) => ({
        nodeId: node.id,
        nodeName: node.name,
        initiatorField:
          node.type === 'approval' && node.approver.type === 'initiatorSelect'
            ? (node.approver.initiatorField ?? null)
            : null,
      }));
  }

  /** 新建流程：校验并规范化 → 落库，保存即生效 */
  async createFlow(input: unknown): Promise<FlowItem> {
    const payload = this.requirePayload(input);
    const { name, formId, definition } = await this.validateFlowPayload(payload);
    const created = await this.FlowDef.create({
      name,
      formId,
      definition,
      isDeleted: false,
    });
    return this.getFlow(Number(created.id));
  }

  /** 编辑流程：名称、绑定表单与定义整体替换 */
  async updateFlow(rawId: unknown, input: unknown): Promise<FlowItem> {
    const flow = await this.getActiveFlow(rawId);
    const payload = this.requirePayload(input);
    const { name, formId, definition } = await this.validateFlowPayload(payload);
    await this.FlowDef.update({ id: flow.id }, { name, formId, definition });
    return this.getFlow(Number(flow.id));
  }

  /** 软删流程定义（进入回收站，记录删除人/删除时间；运行中的实例使用发起时的定义快照，不受影响） */
  async deleteFlow(rawId: unknown, deletedBy: number): Promise<void> {
    const flow = await this.getActiveFlow(rawId);
    await this.FlowDef.update({ id: flow.id }, { isDeleted: true, deletedBy, deletedAt: new Date() });
  }

  /**
   * 批量删除流程定义（整批原子软删进入回收站）：先校验全部 id 存在且未软删，
   * 任一不可删则整批失败并返回具体原因（404「流程不存在（ID：x）」），校验通过后再逐个软删并记录删除人/删除时间；
   * 运行中的实例使用发起时的定义快照，不受影响。
   */
  async batchDeleteFlows(input: unknown, deletedBy: number): Promise<void> {
    const ids = parseBatchDeleteIds(input);
    const flows: FlowDef[] = [];
    for (const id of ids) {
      const flow = await this.FlowDef.findOne({ id });
      if (!flow || flow.isDeleted) {
        throw new ApiError(404, `流程不存在（ID：${id}）`);
      }
      flows.push(flow);
    }
    const deletedAt = new Date();
    for (const flow of flows) {
      await this.FlowDef.update({ id: flow.id }, { isDeleted: true, deletedBy, deletedAt });
    }
  }

  /** 取未软删的流程定义模型 */
  async getActiveFlow(rawId: unknown): Promise<FlowDef> {
    const id = parseFlowId(rawId);
    const flow = await this.FlowDef.findOne({ id });
    if (!flow || flow.isDeleted) {
      throw new ApiError(404, '流程不存在');
    }
    return flow;
  }

  /** 读取流程定义 DSL（兼容 Leoric JSON 列已解析/字符串两种形态；旧定义原样返回） */
  definitionOf(flow: FlowDef): StoredFlowDefinition {
    return readStoredDefinition(flow.definition);
  }

  private requirePayload(input: unknown): Record<string, unknown> {
    if (!isPlainObject(input)) {
      throw new ApiError(400, '流程保存参数格式错误');
    }
    return input;
  }

  /** 校验名称、绑定表单与 v3 流程定义（含审批人存在且启用、连线抄送成员/角色存在） */
  private async validateFlowPayload(
    payload: Record<string, unknown>,
  ): Promise<{ name: string; formId: number; definition: FlowDefinition }> {
    const name = parseFlowName(payload.name);
    const formId = parseFormIdValue(payload.formId);
    const form = await this.findActiveForm(formId);
    const definition = normalizeFlowDefinition(payload.definition);
    await this.assertInitiatorFields(definition.nodes, this.formService.toFormItem(form).fields);
    await this.assertApproversExist(definition.nodes);
    await this.assertEdgeCcRecipientsExist(definition);
    return { name, formId: Number(form.id), definition };
  }

  private async findActiveForm(rawFormId: unknown): Promise<FormDef> {
    const formId = typeof rawFormId === 'number' ? rawFormId : Number(rawFormId);
    if (!Number.isInteger(formId) || formId <= 0) {
      throw new ApiError(400, '绑定表单不存在');
    }
    const form = await this.FormDef.findOne({ id: formId });
    if (!form || form.isDeleted) {
      throw new ApiError(400, '绑定表单不存在');
    }
    return form;
  }

  /** 连线抄送配置校验：指定成员须存在且启用；指定角色须存在；指定组织须为存在的部门 */
  private async assertEdgeCcRecipientsExist(definition: FlowDefinition): Promise<void> {
    for (const edge of definition.edges) {
      const cc = edge.cc;
      if (!cc) {
        continue;
      }
      if (cc.type === 'dept') {
        for (const deptId of cc.deptIds) {
          const dept = await this.SysDept.findOne({ id: deptId });
          if (!dept || dept.isDeleted) {
            throw new ApiError(400, `连线「${edge.id}」的抄送部门不存在：${deptId}`);
          }
        }
        continue;
      }
      if (cc.type === 'role') {
        for (const roleId of cc.roleIds) {
          const role = await this.SysRole.findOne({ id: roleId });
          if (!role || role.isDeleted) {
            throw new ApiError(400, `连线「${edge.id}」的抄送角色不存在：${roleId}`);
          }
        }
        continue;
      }
      for (const userId of cc.userIds) {
        const user = await SysUser.findOne({ id: userId });
        if (!user || user.isDeleted || user.status !== 'enabled') {
          throw new ApiError(400, `连线「${edge.id}」的抄送人不存在或已停用：${userId}`);
        }
      }
    }
  }

  /** 发起人自选绑定字段校验：须存在于绑定表单且为用户弹窗选择器（userPicker，单选或多选） */
  private assertInitiatorFields(nodes: FlowNode[], fields: FormField[]): void {
    for (const node of nodes) {
      if (node.type !== 'approval' || node.approver.type !== 'initiatorSelect') continue;
      const fieldName = node.approver.initiatorField;
      if (!fieldName) continue;
      const field = fields.find((item) => item.name === fieldName);
      if (!field) {
        throw new ApiError(400, `审批节点「${node.name}」绑定的表单字段不存在：${fieldName}`);
      }
      if (field.type !== 'userPicker') {
        throw new ApiError(
          400,
          `审批节点「${node.name}」绑定的表单字段「${field.label}」必须为用户弹窗选择器（userPicker）字段`,
        );
      }
    }
  }

  /** 审批节点审批人配置校验：指定成员须存在且启用；指定角色/指定组织须为存在的角色/部门 */
  private async assertApproversExist(nodes: FlowNode[]): Promise<void> {
    for (const node of nodes) {
      if (node.type !== 'approval') continue;
      if (node.approver.type === 'dept') {
        for (const deptId of node.approver.deptIds) {
          const dept = await this.SysDept.findOne({ id: deptId });
          if (!dept || dept.isDeleted) {
            throw new ApiError(400, `审批节点「${node.name}」的部门不存在：${deptId}`);
          }
        }
        continue;
      }
      if (node.approver.type === 'role') {
        for (const roleId of node.approver.roleIds) {
          const role = await this.SysRole.findOne({ id: roleId });
          if (!role || role.isDeleted) {
            throw new ApiError(400, `审批节点「${node.name}」的角色不存在：${roleId}`);
          }
        }
        continue;
      }
      for (const userId of approverUserIdsOf(node)) {
        const user = await SysUser.findOne({ id: userId });
        if (!user || user.isDeleted || user.status !== 'enabled') {
          throw new ApiError(400, `审批节点「${node.name}」的审批人不存在或已停用：${userId}`);
        }
      }
    }
  }

  private async loadFormNames(): Promise<Map<number, string>> {
    const forms = await this.FormDef.find();
    return new Map(forms.map((form) => [Number(form.id), form.name]));
  }

  private toFlowItem(flow: FlowDef, formNames: Map<number, string>): FlowItem {
    const formId = flow.formId === null || flow.formId === undefined ? null : Number(flow.formId);
    const definition = this.definitionOf(flow);
    const legacy = isLegacyFlowDefinition(definition);
    return {
      id: Number(flow.id),
      name: flow.name,
      formId,
      formName: formId === null ? null : (formNames.get(formId) ?? null),
      definition,
      legacy,
      legacyMessage: legacy ? LEGACY_FLOW_MESSAGE : null,
      createdAt: formatDateTime(flow.createdAt),
      updatedAt: formatDateTime(flow.updatedAt),
    };
  }

  private toBindingItem(flow: FlowDef, formNames: Map<number, string>): FlowBindingItem {
    const item = this.toFlowItem(flow, formNames);
    return { id: item.id, name: item.name, formId: item.formId, formName: item.formName };
  }
}
