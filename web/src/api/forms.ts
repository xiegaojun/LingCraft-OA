import { request } from './http';
import type {
  DeptTreeNode,
  FieldDefaultValue,
  FieldOption,
  FormButtonConfig,
  FormField,
  FormFieldType,
  FormItem,
  FormLayoutNode,
  FormRecordItem,
  FormRecordPage,
  FormRelationRecordOption,
  FormRuleBundle,
  FormRuleNode,
  FormRuleOption,
  FormSettings,
  FormUserOption,
  FormUserTreeNode,
  ListPage,
  ListQuery,
} from '@/types/api';

/**
 * 表单定义保存入参：新格式以 `rule`（可附带 form-create option）为准，服务端派生 fields/layout；
 * 旧设计器保存路径仍可只传规范化后的 `fields` + `layout`（兼容 expand，服务端自动转换为 rule）。
 */
export interface FormPayload {
  name: string;
  tableName?: string | null;
  fields?: FormField[];
  layout?: FormLayoutNode[];
  /** form-create rule JSON：规则数组或 { rule, option }（以 rule 为准） */
  rule?: FormRuleNode[] | FormRuleBundle;
  /** 表单级 form-create option 配置（与 rule 数组同时使用） */
  option?: FormRuleOption;
  /** 启用草稿开关 */
  draftEnabled?: boolean;
  /** 合并保存与提交开关 */
  mergeSaveSubmit?: boolean;
  /** 表单按钮配置 */
  buttons?: FormButtonConfig[];
  /** 表单级配置（标签位置/宽度、尺寸、必填星号、提交/重置按钮、表单事件） */
  settings?: FormSettings;
}

/** 表单设计列表（统一分页形状，排除已软删）；keyword 按名称/表名搜索 */
export function fetchForms(query: ListQuery = {}): Promise<ListPage<FormItem>> {
  return request<ListPage<FormItem>>({
    url: '/forms',
    method: 'GET',
    params: query,
  });
}

/** 表单候选项：未删除表单的 id 与名称（表单设计器关联目标用） */
export function fetchFormOptions(): Promise<{ forms: Array<{ id: number; name: string }> }> {
  return request<{ forms: Array<{ id: number; name: string }> }>({
    url: '/forms/options',
    method: 'GET',
  });
}

/** 批量删除表单（整批原子软删：任一不可删则整批失败并返回具体原因；不删除业务表） */
export function batchDeleteForms(ids: number[]): Promise<null> {
  return request<null>({
    url: '/forms/batch-delete',
    method: 'POST',
    data: { ids },
  });
}

/** 表单定义详情 */
export function fetchForm(id: number): Promise<FormItem> {
  return request<FormItem>({
    url: `/forms/${id}`,
    method: 'GET',
  });
}

/** 保存新表单（后端校验后创建业务表） */
export function createForm(payload: FormPayload): Promise<FormItem> {
  return request<FormItem>({
    url: '/forms',
    method: 'POST',
    data: payload,
  });
}

/** 编辑表单（名称/布局/字段属性） */
export function updateForm(id: number, payload: Partial<FormPayload>): Promise<FormItem> {
  return request<FormItem>({
    url: `/forms/${id}`,
    method: 'PUT',
    data: payload,
  });
}

/** 删除表单（仅软删元数据，不删除业务表） */
export function deleteForm(id: number): Promise<null> {
  return request<null>({
    url: `/forms/${id}`,
    method: 'DELETE',
  });
}

/** 业务记录分页列表（排除软删） */
export function fetchRecords(
  formId: number,
  params: { page?: number; pageSize?: number } = {},
): Promise<FormRecordPage> {
  return request<FormRecordPage>({
    url: `/forms/${formId}/records`,
    method: 'GET',
    params,
  });
}

/** 业务记录详情 */
export function fetchRecord(formId: number, recordId: number): Promise<FormRecordItem> {
  return request<FormRecordItem>({
    url: `/forms/${formId}/records/${recordId}`,
    method: 'GET',
  });
}

/**
 * 业务记录写操作选项：menuId 作为 X-Menu-Id 请求头提交（表单菜单窗口用表单菜单 id，视图菜单窗口用视图菜单 id）；
 * 写接口必填该请求头：表单菜单入口需菜单权限，视图菜单入口还需对应按钮权限码 menu:<menuId>:add|edit|delete。
 * draft 为 true 时按草稿保存（`?draft=1`）：跳过必填校验，记录 flow_status 保持 none。
 */
export interface RecordActionOptions {
  menuId?: number;
  draft?: boolean;
}

function recordActionHeaders(options?: RecordActionOptions): Record<string, string> | undefined {
  return options?.menuId ? { 'X-Menu-Id': String(options.menuId) } : undefined;
}

function recordActionParams(options?: RecordActionOptions): Record<string, string> | undefined {
  return options?.draft ? { draft: '1' } : undefined;
}

/** 新增业务记录 */
export function createRecord(
  formId: number,
  data: Record<string, unknown>,
  options?: RecordActionOptions,
): Promise<FormRecordItem> {
  return request<FormRecordItem>({
    url: `/forms/${formId}/records`,
    method: 'POST',
    data,
    params: recordActionParams(options),
    headers: recordActionHeaders(options),
  });
}

/** 更新业务记录 */
export function updateRecord(
  formId: number,
  recordId: number,
  data: Record<string, unknown>,
  options?: RecordActionOptions,
): Promise<FormRecordItem> {
  return request<FormRecordItem>({
    url: `/forms/${formId}/records/${recordId}`,
    method: 'PUT',
    data,
    params: recordActionParams(options),
    headers: recordActionHeaders(options),
  });
}

/** 软删业务记录 */
export function deleteRecord(formId: number, recordId: number, options?: RecordActionOptions): Promise<null> {
  return request<null>({
    url: `/forms/${formId}/records/${recordId}`,
    method: 'DELETE',
    headers: recordActionHeaders(options),
  });
}

/** 业务组件「用户选择」候选项：启用用户扁平列表 + 按部门分组的树形结构（仅需登录） */
export interface FormUserOptionsData {
  users: FormUserOption[];
  userTree: FormUserTreeNode[];
}

/** 业务组件「用户选择」候选项数据（扁平列表与树形分组一次取回） */
export function fetchFormUserOptionData(): Promise<FormUserOptionsData> {
  return request<FormUserOptionsData>({
    url: '/form-options/users',
    method: 'GET',
  });
}

/** 业务组件「用户选择」候选项：启用用户扁平列表（仅需登录） */
export async function fetchFormUserOptions(): Promise<FormUserOption[]> {
  const data = await fetchFormUserOptionData();
  return data.users;
}

/** 业务组件「部门选择」候选项：部门树（仅需登录） */
export async function fetchFormDeptOptions(): Promise<DeptTreeNode[]> {
  const data = await request<{ depts: DeptTreeNode[] }>({
    url: '/form-options/depts',
    method: 'GET',
  });
  return data.depts;
}

/** 业务组件「角色弹窗选择器」候选项：角色列表（含备注供带出字段；仅需登录） */
export async function fetchFormRoleOptions(): Promise<Array<{ id: number; name: string; remark: string | null }>> {
  const data = await request<{ roles: Array<{ id: number; name: string; remark: string | null }> }>({
    url: '/form-options/roles',
    method: 'GET',
  });
  return data.roles;
}

/** 业务组件「关联表单」候选项：目标表单未软删记录（id + 推导标题，仅需登录） */
export async function fetchFormRecordOptions(formId: number): Promise<FormRelationRecordOption[]> {
  const data = await request<{ records: FormRelationRecordOption[] }>({
    url: `/form-options/records/${formId}`,
    method: 'GET',
  });
  return data.records;
}

/** 表单上传组件：上传文件到文件域「业务文件」日期归档目录（source=business），返回文件项（id/name/url） */
export function uploadFormFieldFile(file: File): Promise<Array<{ id: number; name: string; url: string }>> {
  const data = new FormData();
  data.append('source', 'business');
  data.append('files', file, file.name);
  return request<Array<{ id: number; name: string; url: string }>>({
    url: '/files/upload',
    method: 'POST',
    data,
    timeout: 120000,
  }).then((items) => items.map((item) => ({ id: item.id, name: item.name, url: item.url })));
}

export type { FieldDefaultValue, FieldOption, FormField, FormFieldType, FormLayoutNode, FormRuleNode };
