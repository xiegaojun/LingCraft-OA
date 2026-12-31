/** 桌面拖拽自定义 MIME：应用图标（桌面顶层或分组面板内）拖到分组图标 / 桌面空白区域 */
export const DESKTOP_MENU_DRAG_MIME = 'application/x-lc-menu';
/** 桌面拖拽自定义 MIME：桌面分组图标用于顶层手动排序（分组不可拖入分组嵌套） */
export const DESKTOP_GROUP_DRAG_MIME = 'application/x-lc-group';

/** 当前正在拖拽的桌面顶层/面板项信息（HTML5 dragover 阶段无法读取 dataTransfer.getData，用内存态补充） */
export interface ActiveDesktopDrag {
  kind: 'menu' | 'group';
  key: string;
  menuId?: number;
  groupId?: string;
  /** 拖拽源来自分组面板时记录原分组 id（拖出到顶层时需同步移出该分组） */
  fromGroupId: string | null;
}

let activeDesktopDrag: ActiveDesktopDrag | null = null;

export function setActiveDesktopDrag(info: ActiveDesktopDrag | null): void {
  activeDesktopDrag = info;
}

export function getActiveDesktopDrag(): ActiveDesktopDrag | null {
  return activeDesktopDrag;
}

export function clearActiveDesktopDrag(): void {
  activeDesktopDrag = null;
}

/** 当前拖拽是否携带桌面应用（菜单 id）数据：仅应用图标可拖入分组 */
export function hasMenuDrag(event: DragEvent): boolean {
  const types = event.dataTransfer?.types;
  if (!types) return false;
  return Array.from(types).includes(DESKTOP_MENU_DRAG_MIME);
}

/** 当前拖拽是否携带桌面顶层项（应用图标或分组图标）数据 */
export function hasDesktopItemDrag(event: DragEvent): boolean {
  const types = event.dataTransfer?.types;
  if (!types) return false;
  const list = Array.from(types);
  return list.includes(DESKTOP_MENU_DRAG_MIME) || list.includes(DESKTOP_GROUP_DRAG_MIME);
}

/** 读取被拖拽的应用菜单 id；无效数据返回 null */
export function readDraggedMenuId(event: DragEvent): number | null {
  const raw = event.dataTransfer?.getData(DESKTOP_MENU_DRAG_MIME);
  if (!raw) return null;
  const menuId = Number(raw);
  return Number.isInteger(menuId) && menuId > 0 ? menuId : null;
}

/** 在 dragstart 事件上写入被拖拽的应用菜单 id */
export function writeDraggedMenuId(event: DragEvent, menuId: number): void {
  if (!event.dataTransfer) return;
  event.dataTransfer.setData(DESKTOP_MENU_DRAG_MIME, String(menuId));
  event.dataTransfer.effectAllowed = 'move';
}

/** 在 dragstart 事件上写入被拖拽的分组图标 id（仅用于顶层排序） */
export function writeDraggedGroupId(event: DragEvent, groupId: string): void {
  if (!event.dataTransfer) return;
  event.dataTransfer.setData(DESKTOP_GROUP_DRAG_MIME, groupId);
  event.dataTransfer.effectAllowed = 'move';
}
