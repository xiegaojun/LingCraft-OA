import { request } from './http';
import type {
  FieldDefaultValue,
  FieldOption,
  FormField,
  FormFieldType,
  FormItem,
  FormLayoutNode,
  FormRecordItem,
  FormRecordPage,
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

/** 新增业务记录 */
export function createRecord(formId: number, data: Record<string, unknown>): Promise<FormRecordItem> {
  return request<FormRecordItem>({
    url: `/forms/${formId}/records`,
    method: 'POST',
    data,
  });
}

/** 更新业务记录 */
export function updateRecord(
  formId: number,
  recordId: number,
  data: Record<string, unknown>,
): Promise<FormRecordItem> {
  return request<FormRecordItem>({
    url: `/forms/${formId}/records/${recordId}`,
    method: 'PUT',
    data,
  });
}

/** 软删业务记录 */
export function deleteRecord(formId: number, recordId: number): Promise<null> {
  return request<null>({
    url: `/forms/${formId}/records/${recordId}`,
    method: 'DELETE',
  });
}

export type { FieldDefaultValue, FieldOption, FormField, FormFieldType, FormLayoutNode };
