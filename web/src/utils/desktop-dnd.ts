/** 桌面拖拽自定义 MIME：应用图标（桌面顶层或分组面板内）拖到分组图标 / 桌面空白区域 */
export const DESKTOP_MENU_DRAG_MIME = 'application/x-lc-menu';

/** 当前拖拽是否携带桌面应用（菜单 id）数据：仅应用图标可拖入分组，分组图标不可拖动（不支持嵌套） */
export function hasMenuDrag(event: DragEvent): boolean {
  const types = event.dataTransfer?.types;
  if (!types) return false;
  return Array.from(types).includes(DESKTOP_MENU_DRAG_MIME);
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
