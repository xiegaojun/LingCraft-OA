import { request, requestBlob } from './http';
import type { FileFolderItem, FileFolderNode, FileItem, ListPage } from '@/types/api';

/** 文件列表排序方式：name 名称升序 / date 修改日期降序（默认）/ size 大小降序 */
export type FileSort = 'name' | 'date' | 'size';

export interface FileListQuery {
  /** 文件夹 id；'root' 仅根目录文件（原文件夹被删除后经回收站恢复到根目录的文件）；不传为全部文件夹 */
  folderId?: number | 'root';
  keyword?: string;
  page: number;
  pageSize: number;
  /** 资源管理器页签旧排序参数：name 名称升序 / date 修改日期降序 / size 大小降序 */
  sort?: FileSort;
  /** 列排序（ADR-0026）：排序字段（name/size/mime/source/createdAt）与方向；缺省 createdAt 倒序 */
  sortField?: string;
  sortOrder?: 'asc' | 'desc';
}

/** 文件管理：文件夹树（归档只读根 + 日期层级 + 用户文件夹） */
export function fetchFileFolderTree(): Promise<FileFolderNode[]> {
  return request<FileFolderNode[]>({
    url: '/files/folders/tree',
    method: 'GET',
  });
}

export interface FileSearchQuery {
  keyword?: string;
  page: number;
  pageSize: number;
  /** 资源管理器页签旧排序参数：name 名称升序 / date 修改日期降序 / size 大小降序 */
  sort?: FileSort;
  /** 列排序（ADR-0026）：排序字段与方向；缺省 createdAt 倒序 */
  sortField?: string;
  sortOrder?: 'asc' | 'desc';
}

/** 文件管理：文件列表（统一分页形状；可按文件夹、文件名关键词过滤与排序） */
export function fetchFiles(params: FileListQuery): Promise<ListPage<FileItem>> {
  return request<ListPage<FileItem>>({
    url: '/files',
    method: 'GET',
    params,
  });
}

/** 文件管理：跨文件夹全局搜索（统一分页形状；按文件名匹配当前可见文件，返回文件及所在文件夹路径 folderPath，支持排序） */
export function searchFiles(params: FileSearchQuery): Promise<ListPage<FileItem>> {
  return request<ListPage<FileItem>>({
    url: '/files/search',
    method: 'GET',
    params,
  });
}

/** 文件管理：上传文件到用户文件夹（source=file，多选） */
export function uploadManagedFiles(files: File[], folderId: number): Promise<FileItem[]> {
  const data = new FormData();
  data.append('source', 'file');
  data.append('folderId', String(folderId));
  for (const file of files) {
    data.append('files', file, file.name);
  }
  return request<FileItem[]>({
    url: '/files/upload',
    method: 'POST',
    data,
    timeout: 120000,
  });
}

/** 文件管理：新建用户文件夹（parentId 为空表示根级） */
export function createFileFolder(payload: { name: string; parentId?: number | null }): Promise<FileFolderItem> {
  return request<FileFolderItem>({
    url: '/files/folders',
    method: 'POST',
    data: payload,
  });
}

/** 文件管理：重命名用户文件夹 */
export function renameFileFolder(id: number, name: string): Promise<FileFolderItem> {
  return request<FileFolderItem>({
    url: `/files/folders/${id}`,
    method: 'PUT',
    data: { name },
  });
}

/** 文件管理：移动用户文件夹（parentId 为 null 表示移到根级） */
export function moveFileFolder(id: number, parentId: number | null): Promise<FileFolderItem> {
  return request<FileFolderItem>({
    url: `/files/folders/${id}/move`,
    method: 'POST',
    data: { parentId },
  });
}

/** 文件管理：删除用户文件夹（递归删除子文件夹并软删其中文件） */
export function deleteFileFolder(id: number): Promise<null> {
  return request<null>({
    url: `/files/folders/${id}`,
    method: 'DELETE',
  });
}

/** 文件管理：重命名文件 */
export function renameFile(id: number, name: string): Promise<FileItem> {
  return request<FileItem>({
    url: `/files/${id}`,
    method: 'PUT',
    data: { name },
  });
}

/** 文件管理：移动文件到用户文件夹 */
export function moveFile(id: number, folderId: number): Promise<FileItem> {
  return request<FileItem>({
    url: `/files/${id}/move`,
    method: 'POST',
    data: { folderId },
  });
}

/** 文件管理：软删文件（直链与列表随即可失效） */
export function deleteFile(id: number): Promise<null> {
  return request<null>({
    url: `/files/${id}`,
    method: 'DELETE',
  });
}

/** 文件管理：下载文件（携带登录令牌，返回 Blob） */
export function downloadFile(id: number): Promise<Blob> {
  return requestBlob({
    url: `/files/${id}/download`,
    method: 'GET',
    timeout: 120000,
  });
}
