import { request } from './http';
import type {
  DeptTreeNode,
  FieldDefaultValue,
  FieldOption,
  FormField,
  FormFieldType,
  FormItem,
  FormLayoutNode,
  FormRecordItem,
  FormRecordPage,
  FormRelationRecordOption,
  FormUserOption,
  FormUserTreeNode,
} from '@/types/api';

/** 表单定义保存入参（字段与布局为规范化后的元数据；未知属性会被后端忽略） */
export interface FormPayload {
  name: string;
  tableName?: string | null;
  fields: FormField[];
  layout: FormLayoutNode[];
}

/** 表单定义列表（排除已软删），可选关键字按名称/表名搜索 */
export function fetchForms(keyword?: string): Promise<FormItem[]> {
  const kw = keyword?.trim();
  return request<FormItem[]>({
    url: kw ? `/forms?keyword=${encodeURIComponent(kw)}` : '/forms',
    method: 'GET',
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
 */
export interface RecordActionOptions {
  menuId?: number;
}

function recordActionHeaders(options?: RecordActionOptions): Record<string, string> | undefined {
  return options?.menuId ? { 'X-Menu-Id': String(options.menuId) } : undefined;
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

/** 业务组件「关联表单」候选项：目标表单未软删记录（id + 推导标题，仅需登录） */
export async function fetchFormRecordOptions(formId: number): Promise<FormRelationRecordOption[]> {
  const data = await request<{ records: FormRelationRecordOption[] }>({
    url: `/form-options/records/${formId}`,
    method: 'GET',
  });
  return data.records;
}

export type { FieldDefaultValue, FieldOption, FormField, FormFieldType, FormLayoutNode };
