import { request } from './http';
import type {
  FormItem,
  FormRecordItem,
  ListPage,
  RecycleBuiltinEntityType,
  RecycleBuiltinItem,
  RecycleFileItem,
  RecyclePurgeResult,
  RecycleRecordItem,
  RecycleRestoreResult,
} from '@/types/api';

/** 回收站分页查询（默认每页 10 条） */
export interface RecycleListQuery {
  page: number;
  pageSize: number;
  /** 列排序（ADR-0026）：排序字段（formName/name/deletedBy/deletedAt 等）与方向；缺省 deletedAt 倒序 */
  sortField?: string;
  sortOrder?: 'asc' | 'desc';
}

/** 回收站：数据页签分页列表（仅当前账号删除的表单业务记录，含草稿） */
export function fetchRecycleRecords(params: RecycleListQuery): Promise<ListPage<RecycleRecordItem>> {
  return request<ListPage<RecycleRecordItem>>({
    url: '/recycle/records',
    method: 'GET',
    params,
  });
}

/**
 * 回收站：已删除记录详情（「查看」只读详情标签用；票 #84）。
 * 仅当前账号本人删除的软删记录可读，未删除/他人删除/不存在返回 404。
 */
export function fetchDeletedRecycleRecord(formId: number, recordId: number): Promise<FormRecordItem> {
  return request<FormRecordItem>({
    url: `/recycle/records/${formId}/${recordId}`,
    method: 'GET',
  });
}

/**
 * 回收站：已删记录「查看」用的表单定义（票 #98），含已软删的表单定义——
 * 普通定义接口 `/forms/:id` 对软删定义 404、对无表单设计/表单菜单权限的账号 403，无法渲染已删记录详情。
 * 隔离口径不放宽：仅当当前账号在该表单下有本人删除的软删记录时可读，否则 404。
 */
export function fetchRecycleFormDefinition(formId: number): Promise<FormItem> {
  return request<FormItem>({
    url: `/recycle/forms/${formId}`,
    method: 'GET',
  });
}

/** 回收站：恢复单条业务记录（取消软删并清空删除标记；需恢复（业务数据）权限） */
export function restoreRecycleRecord(formId: number, recordId: number): Promise<null> {
  return request<null>({
    url: `/recycle/records/${formId}/${recordId}/restore`,
    method: 'POST',
  });
}

/** 回收站：彻底删除单条业务记录（物理删除业务表行，不可恢复） */
export function purgeRecycleRecord(formId: number, recordId: number): Promise<null> {
  return request<null>({
    url: `/recycle/records/${formId}/${recordId}`,
    method: 'DELETE',
  });
}

/** 回收站：全部恢复当前账号删除的业务记录 */
export function restoreAllRecycleRecords(): Promise<RecycleRestoreResult> {
  return request<RecycleRestoreResult>({
    url: '/recycle/records/restore-all',
    method: 'POST',
  });
}

/** 回收站：全部彻底删除当前账号删除的业务记录（物理删除业务表行，不可恢复） */
export function purgeAllRecycleRecords(): Promise<RecyclePurgeResult> {
  return request<RecyclePurgeResult>({
    url: '/recycle/records/purge-all',
    method: 'POST',
  });
}

/** 回收站：文件页签分页列表（全部已删除文件，内置应用数据） */
export function fetchRecycleFiles(params: RecycleListQuery): Promise<ListPage<RecycleFileItem>> {
  return request<ListPage<RecycleFileItem>>({
    url: '/recycle/files',
    method: 'GET',
    params,
  });
}

/** 回收站：恢复单个文件（原文件夹已软删则回到根目录；需恢复（内置应用数据）权限） */
export function restoreRecycleFile(id: number): Promise<null> {
  return request<null>({
    url: `/recycle/files/${id}/restore`,
    method: 'POST',
  });
}

/** 回收站：彻底删除单个文件（删除元数据行与磁盘物理文件，不可恢复；需彻底删除（内置应用数据）权限） */
export function purgeRecycleFile(id: number): Promise<null> {
  return request<null>({
    url: `/recycle/files/${id}`,
    method: 'DELETE',
  });
}

/** 回收站：全部恢复全部已删除文件（内置应用数据） */
export function restoreAllRecycleFiles(): Promise<RecycleRestoreResult> {
  return request<RecycleRestoreResult>({
    url: '/recycle/files/restore-all',
    method: 'POST',
  });
}

/** 回收站：全部彻底删除全部已删除文件（删除元数据行与磁盘物理文件，不可恢复） */
export function purgeAllRecycleFiles(): Promise<RecyclePurgeResult> {
  return request<RecyclePurgeResult>({
    url: '/recycle/files/purge-all',
    method: 'POST',
  });
}

/** 回收站：内置应用页签分页列表（全部内置应用删除的实体） */
export function fetchRecycleBuiltin(params: RecycleListQuery): Promise<ListPage<RecycleBuiltinItem>> {
  return request<ListPage<RecycleBuiltinItem>>({
    url: '/recycle/builtin',
    method: 'GET',
    params,
  });
}

/** 回收站：恢复单个内置应用实体（需恢复（内置应用数据）权限） */
export function restoreRecycleBuiltin(type: RecycleBuiltinEntityType, id: number): Promise<null> {
  return request<null>({
    url: `/recycle/builtin/${type}/${id}/restore`,
    method: 'POST',
  });
}

/** 回收站：彻底删除单个内置应用实体（物理删行并清理关联，不可恢复；需彻底删除（内置应用数据）权限） */
export function purgeRecycleBuiltin(type: RecycleBuiltinEntityType, id: number): Promise<null> {
  return request<null>({
    url: `/recycle/builtin/${type}/${id}`,
    method: 'DELETE',
  });
}

/** 回收站：全部恢复全部内置应用数据 */
export function restoreAllRecycleBuiltin(): Promise<RecycleRestoreResult> {
  return request<RecycleRestoreResult>({
    url: '/recycle/builtin/restore-all',
    method: 'POST',
  });
}

/** 回收站：全部彻底删除全部内置应用数据 */
export function purgeAllRecycleBuiltin(): Promise<RecyclePurgeResult> {
  return request<RecyclePurgeResult>({
    url: '/recycle/builtin/purge-all',
    method: 'POST',
  });
}
