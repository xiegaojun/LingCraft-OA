import { AccessLevel, Inject, SingletonProto } from 'egg';
import { SysMenu, type MenuContentType } from '../model/SysMenu.ts';

export interface MenuItem {
  id: number;
  name: string;
  icon: string;
  sort: number;
  contentType: MenuContentType;
  target: string | null;
  code: string | null;
  isBuiltin: boolean;
}

@SingletonProto({ accessLevel: AccessLevel.PUBLIC })
export class MenuService {
  @Inject()
  private readonly SysMenu: typeof SysMenu;

  /**
   * 当前用户可见的菜单，按菜单排序值升序（同值按 id 升序）。
   * 目前返回全部菜单；角色菜单权限过滤在角色管理票（#6）接入。
   */
  async listVisibleMenus(): Promise<MenuItem[]> {
    const menus = await this.SysMenu.find().order('sort', 'asc').order('id', 'asc');
    return menus.map((menu) => this.toMenuItem(menu));
  }

  private toMenuItem(menu: SysMenu): MenuItem {
    return {
      id: Number(menu.id),
      name: menu.name,
      icon: menu.icon,
      sort: Number(menu.sort),
      contentType: menu.contentType,
      target: menu.target ?? null,
      code: menu.code ?? null,
      isBuiltin: Boolean(menu.isBuiltin),
    };
  }
}
