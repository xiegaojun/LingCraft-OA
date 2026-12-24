import type { SysFileFolder } from '../model/SysFileFolder.ts';

/**
 * 从根到指定文件夹的名称路径（用于归档位置/回收站原文件夹路径展示与断言）。
 * folderId 为 null（根目录）或文件夹已不存在（如文件夹被删除）时返回空数组。
 */
export function buildFolderPath(folderId: number | null, foldersById: Map<number, SysFileFolder>): string[] {
  const names: string[] = [];
  const visited = new Set<number>();
  let current = folderId === null ? undefined : foldersById.get(folderId);
  while (current && !visited.has(Number(current.id))) {
    visited.add(Number(current.id));
    names.unshift(current.name);
    const rawParentId = current.parentId;
    const parentId = rawParentId === null || rawParentId === undefined ? null : Number(rawParentId);
    current = parentId === null ? undefined : foldersById.get(parentId);
  }
  return names;
}
