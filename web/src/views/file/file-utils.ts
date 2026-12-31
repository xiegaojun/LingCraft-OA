import type { FileFolderNode } from '@/types/api';

/** 扁平文件夹树节点（含深度，用于移动目标下拉等缩进展示） */
export interface FlatFolder {
  node: FileFolderNode;
  depth: number;
}

/** 文件夹下拉选项（id 0 用于移动对话框的「根目录（顶级）」） */
export interface FolderSelectOption {
  id: number;
  label: string;
}

export function flattenFolders(nodes: FileFolderNode[], depth = 0, out: FlatFolder[] = []): FlatFolder[] {
  for (const node of nodes) {
    out.push({ node, depth });
    flattenFolders(node.children ?? [], depth + 1, out);
  }
  return out;
}

export function findFolder(nodes: FileFolderNode[], id: number | null): FileFolderNode | null {
  if (id === null) {
    return null;
  }
  for (const node of nodes) {
    if (node.id === id) {
      return node;
    }
    const found = findFolder(node.children ?? [], id);
    if (found) {
      return found;
    }
  }
  return null;
}

/** 从根到目标文件夹的路径节点（含目标自身）；不存在返回空数组 */
export function folderPathNodes(nodes: FileFolderNode[], id: number | null): FileFolderNode[] {
  if (id === null) {
    return [];
  }
  for (const node of nodes) {
    if (node.id === id) {
      return [node];
    }
    const childPath = folderPathNodes(node.children ?? [], id);
    if (childPath.length > 0) {
      return [node, ...childPath];
    }
  }
  return [];
}

/** 文件夹自身及全部子孙文件夹 id（移动文件夹时排除，避免移入自身/子孙） */
export function collectSubtreeIds(node: FileFolderNode): Set<number> {
  const ids = new Set<number>();
  const stack: FileFolderNode[] = [node];
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (ids.has(current.id)) {
      continue;
    }
    ids.add(current.id);
    stack.push(...(current.children ?? []));
  }
  return ids;
}

export function formatFileSize(size: number): string {
  if (size < 1024) {
    return `${size} B`;
  }
  if (size < 1024 * 1024) {
    return `${(size / 1024).toFixed(1)} KB`;
  }
  if (size < 1024 * 1024 * 1024) {
    return `${(size / 1024 / 1024).toFixed(1)} MB`;
  }
  return `${(size / 1024 / 1024 / 1024).toFixed(1)} GB`;
}

/**
 * 在浏览器新标签打开文件免登录直链（/files/<uuid>，ADR-0007），供「文件管理」与「资源管理器」双击文件共用。
 * 用 noopener/noreferrer 断开 opener：直链内容可能是用户上传的 HTML，避免其反向访问本应用页面。
 * 浏览器不能内联渲染的类型（docx/xlsx 等）会触发下载，属预期行为。
 */
export function openFileDirectLink(url: string): void {
  window.open(`${window.location.origin}${url}`, '_blank', 'noopener,noreferrer');
}

/** 写入剪贴板：优先异步 Clipboard API（安全上下文），否则回退到 execCommand */
export async function writeClipboard(text: string): Promise<void> {
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch {
      // 回退到 execCommand 复制
    }
  }
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.top = '-1000px';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  textarea.select();
  const copied = (() => {
    try {
      return document.execCommand('copy');
    } finally {
      textarea.remove();
    }
  })();
  if (!copied) {
    throw new Error('copy failed');
  }
}
