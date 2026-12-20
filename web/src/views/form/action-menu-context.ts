import { fetchView } from '@/api/views';
import type { MenuItem, ViewItem } from '@/types/api';
import { menuButtonCode } from './form-buttons';

/** 表单记录写操作入口菜单上下文解析参数（脚本 api.openForm 跨表单打开场景共用） */
export interface ActionMenuContextOptions {
  /** 当前用户可访问的桌面菜单（desktop store 的 menus） */
  menus: MenuItem[];
  /** 目标表单 id */
  targetFormId: number;
  /** 目标为编辑记录（recordId > 0）还是新增 */
  editing: boolean;
  /** 脚本显式传入的 params.permissionMenuId（合法正整数时优先） */
  explicitPermissionMenuId?: unknown;
  /** 当前入口菜单 id（同表单且具备写权限时沿用当前上下文） */
  currentMenuId?: number | null;
  /** 当前用户是否拥有按钮权限码（auth store hasButton；admin 始终为真） */
  hasButton: (code: string) => boolean;
  /** 视图定义读取（缺省走 GET /api/views/:id；失败视为不可用） */
  loadView?: (viewId: number) => Promise<ViewItem | null>;
}

/**
 * 解析打开目标表单记录（新增/编辑）可用的入口菜单 id（写记录 X-Menu-Id 与按钮权限上下文）：
 * 1. 显式 params.permissionMenuId（合法正整数）优先；
 * 2. 当前入口菜单仍指向目标表单且具备写权限时沿用——表单菜单仅需菜单权限，视图菜单须数据源为该表单
 *    并具备按钮权限 menu:<menuId>:add（新增）/ edit（编辑）；
 * 3. 否则在当前用户菜单中找指向目标表单的表单菜单（按菜单排序取首个）；
 * 4. 再找指向目标表单（数据源为该表单的未删视图）且具备对应按钮权限的视图菜单；
 * 5. 都没有返回 null（不猜测上下文，保存/提交由服务端按权限校验自然拒绝）。
 */
export async function resolveActionMenuId(options: ActionMenuContextOptions): Promise<number | null> {
  const explicit = options.explicitPermissionMenuId;
  if (typeof explicit === 'number' && Number.isInteger(explicit) && explicit > 0) {
    return explicit;
  }
  const requiredAction = options.editing ? 'edit' : 'add';
  const loadView =
    options.loadView ??
    (async (viewId: number): Promise<ViewItem | null> => {
      try {
        return await fetchView(viewId);
      } catch {
        return null;
      }
    });
  const viewFormIds = new Map<number, number | null>();
  const viewFormIdOf = async (viewId: number): Promise<number | null> => {
    if (viewFormIds.has(viewId)) {
      return viewFormIds.get(viewId) ?? null;
    }
    const view = await loadView(viewId);
    const formId = view && view.formId !== null && view.formId !== undefined ? Number(view.formId) : null;
    viewFormIds.set(viewId, formId);
    return formId;
  };
  const menuGrantsWrite = async (menu: MenuItem): Promise<boolean> => {
    if (menu.contentType === 'form') {
      return menu.target !== null && menu.target !== undefined && Number(menu.target) === options.targetFormId;
    }
    if (menu.contentType !== 'view') {
      return false;
    }
    const viewId = Number(menu.target);
    if (!Number.isInteger(viewId) || viewId <= 0) {
      return false;
    }
    if (!options.hasButton(menuButtonCode(menu.id, requiredAction))) {
      return false;
    }
    return (await viewFormIdOf(viewId)) === options.targetFormId;
  };
  const currentMenu =
    typeof options.currentMenuId === 'number' && options.currentMenuId > 0
      ? options.menus.find((menu) => Number(menu.id) === options.currentMenuId)
      : undefined;
  if (currentMenu && (await menuGrantsWrite(currentMenu))) {
    return Number(currentMenu.id);
  }
  const formMenu = options.menus.find(
    (menu) =>
      menu.contentType === 'form' &&
      menu.target !== null &&
      menu.target !== undefined &&
      Number(menu.target) === options.targetFormId,
  );
  if (formMenu) {
    return Number(formMenu.id);
  }
  for (const menu of options.menus) {
    if (menu.contentType !== 'view') {
      continue;
    }
    if (await menuGrantsWrite(menu)) {
      return Number(menu.id);
    }
  }
  return null;
}
