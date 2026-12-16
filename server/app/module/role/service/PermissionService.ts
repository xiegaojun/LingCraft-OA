import { AccessLevel, Inject, SingletonProto } from 'egg';
import { ApiError } from '../../../lib/api_response.ts';
import { isSuperAdmin, SysUser } from '../../auth/model/SysUser.ts';
import { SysButton } from '../../button/model/SysButton.ts';
import { SysMenu } from '../../menu/model/SysMenu.ts';
import { SysRoleButton } from '../model/SysRoleButton.ts';
import { SysRoleMenu } from '../model/SysRoleMenu.ts';
import { SysUserRole } from '../model/SysUserRole.ts';

/** 用户权限：可访问菜单 id 集合、可访问内置菜单 code 集合与按钮权限码集合（所有角色权限的并集） */
export interface UserPermissions {
  menuIds: number[];
  menuCodes: string[];
  buttonCodes: string[];
}

/**
 * 权限计算与校验：
 * - 普通用户：权限 = 其全部角色的菜单权限与按钮权限的并集；
 * - 内置超管 admin：绕过所有权限校验，始终拥有全部菜单与全部按钮权限码。
 */
@SingletonProto({ accessLevel: AccessLevel.PUBLIC })
export class PermissionService {
  @Inject()
  private readonly SysUserRole: typeof SysUserRole;

  @Inject()
  private readonly SysRoleMenu: typeof SysRoleMenu;

  @Inject()
  private readonly SysRoleButton: typeof SysRoleButton;

  @Inject()
  private readonly SysMenu: typeof SysMenu;

  @Inject()
  private readonly SysButton: typeof SysButton;

  /** 用户拥有的角色 id 列表 */
  async getUserRoleIds(userId: number): Promise<number[]> {
    const links = await this.SysUserRole.find({ userId });
    return links.map((link) => Number(link.roleId));
  }

  /**
   * 用户权限集合：
   * - 菜单权限 = 所有角色授权的菜单并集（按菜单排序值升序，仅包含仍存在的菜单）；
   * - 按钮权限码 = 所有角色授权的按钮并集（按按钮 id 升序，仅包含仍存在的按钮）；
   * - 内置超管 admin 返回全部菜单与全部按钮权限码。
   */
  async getUserPermissions(user: SysUser): Promise<UserPermissions> {
    const menus = await this.SysMenu.find().order('sort', 'asc').order('id', 'asc');
    const buttons = await this.SysButton.find().order('id', 'asc');
    if (isSuperAdmin(user)) {
      return {
        menuIds: menus.map((menu) => Number(menu.id)),
        menuCodes: menus.map((menu) => menu.code).filter((code): code is string => Boolean(code)),
        buttonCodes: buttons.map((button) => button.code),
      };
    }

    const roleIds = new Set(await this.getUserRoleIds(Number(user.id)));
    if (roleIds.size === 0) {
      return { menuIds: [], menuCodes: [], buttonCodes: [] };
    }

    const roleMenuLinks = await this.SysRoleMenu.find();
    const grantedMenuIds = new Set(
      roleMenuLinks.filter((link) => roleIds.has(Number(link.roleId))).map((link) => Number(link.menuId)),
    );
    const visibleMenus = menus.filter((menu) => grantedMenuIds.has(Number(menu.id)));

    const roleButtonLinks = await this.SysRoleButton.find();
    const grantedButtonIds = new Set(
      roleButtonLinks.filter((link) => roleIds.has(Number(link.roleId))).map((link) => Number(link.buttonId)),
    );
    const grantedButtons = buttons.filter((button) => grantedButtonIds.has(Number(button.id)));

    return {
      menuIds: visibleMenus.map((menu) => Number(menu.id)),
      menuCodes: visibleMenus.map((menu) => menu.code).filter((code): code is string => Boolean(code)),
      buttonCodes: grantedButtons.map((button) => button.code),
    };
  }

  /** 用户可访问的菜单 id 集合；返回 null 表示不受限（内置超管） */
  async getAccessibleMenuIds(user: SysUser): Promise<Set<number> | null> {
    if (isSuperAdmin(user)) {
      return null;
    }
    const { menuIds } = await this.getUserPermissions(user);
    return new Set(menuIds);
  }

  /** 用户是否拥有某个菜单的菜单权限（admin 始终为真） */
  async canAccessMenuId(user: SysUser, menuId: number): Promise<boolean> {
    if (isSuperAdmin(user)) {
      return true;
    }
    const accessible = await this.getAccessibleMenuIds(user);
    return accessible !== null && accessible.has(menuId);
  }

  /** 用户是否拥有某内置菜单（按稳定 code）的菜单权限（admin 始终为真） */
  async canAccessMenuCode(user: SysUser, menuCode: string): Promise<boolean> {
    if (isSuperAdmin(user)) {
      return true;
    }
    const menu = await this.SysMenu.findOne({ code: menuCode });
    if (!menu) {
      return false;
    }
    const accessible = await this.getAccessibleMenuIds(user);
    return accessible !== null && accessible.has(Number(menu.id));
  }

  /** 校验用户拥有指定系统菜单的菜单权限；缺失时抛出 403 */
  async assertMenuCode(user: SysUser, menuCode: string): Promise<void> {
    if (await this.canAccessMenuCode(user, menuCode)) {
      return;
    }
    const menu = await this.SysMenu.findOne({ code: menuCode });
    throw new ApiError(403, `无权限访问「${menu?.name ?? menuCode}」`);
  }
}
