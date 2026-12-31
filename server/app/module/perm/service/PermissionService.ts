import { AccessLevel, SingletonProto } from 'egg';
import { ApiError } from '../../../lib/api_response.ts';
import { getRuntimeEnv, type RuntimeEnv } from '../../../lib/runtime_env.ts';
import { inPlaceholders, rawQuery, rawQueryRows } from '../../../lib/raw_query.ts';
import { isSuperAdmin, type SysUser } from '../../auth/model/SysUser.ts';
import { SysButton } from '../../button/model/SysButton.ts';
import { SysMenuButton } from '../../button/model/SysMenuButton.ts';
import { SysMenu } from '../../menu/model/SysMenu.ts';
import { SysRoleButton } from '../../role/model/SysRoleButton.ts';
import { SysRoleMenu } from '../../role/model/SysRoleMenu.ts';
import { SysUserRole } from '../../role/model/SysUserRole.ts';
import { ViewDef } from '../../view/model/ViewDef.ts';
import type { BuiltinAppButtonAction, BuiltinAppMenuCode } from '../lib/fixed_buttons.ts';

import { computeEffectiveButtonCodes, menuButtonCode } from './button_grants.ts';

/** 用户权限：可访问菜单 id 集合、可访问内置菜单 code 集合与按钮权限码集合（所有角色权限的并集） */
export interface UserPermissions {
  menuIds: number[];
  menuCodes: string[];
  buttonCodes: string[];
}

/**
 * 权限计算与校验（独立叶子模块，仅静态访问各元数据模型，避免模块间循环依赖）：
 * - 普通用户：权限 = 其全部角色的菜单权限与按钮权限的并集；
 * - 内置超管 admin：绕过所有权限校验，始终拥有全部菜单与全部按钮权限码。
 */
@SingletonProto({ accessLevel: AccessLevel.PUBLIC })
export class PermissionService {
  /** 用户拥有的角色 id 列表（按 user_id 参数化精确查询；已软删角色视同不存在） */
  async getUserRoleIds(userId: number): Promise<number[]> {
    const rows = rawQueryRows(
      await rawQuery(
        SysUserRole,
        `SELECT ur.role_id AS role_id FROM \`sys_user_role\` ur
         JOIN \`sys_role\` r ON r.id = ur.role_id AND r.is_deleted = 0
         WHERE ur.user_id = ?`,
        [userId],
      ),
    );
    return rows.map((row) => Number(row.role_id));
  }

  /**
   * 用户权限集合：
   * - 菜单权限 = 所有角色授权的菜单并集（按菜单排序值升序，仅包含仍存在的菜单）；
   * - 按钮权限码 = 所有角色授权的按钮配置（两层按钮模型：标准按钮 `menu:<menuId>:<action>`、
   *   自定义按钮定义 code；兼容 v1 遗留按钮授权）的并集（按按钮定义 id 升序去重）；
   * - 内置超管 admin 返回全部菜单与全部按钮定义权限码。
   */
  async getUserPermissions(user: SysUser): Promise<UserPermissions> {
    if (isSuperAdmin(user)) {
      const menus = (await SysMenu.find().order('sort', 'asc').order('id', 'asc')).filter((menu) => !menu.isDeleted);
      const buttons = await SysButton.find().order('id', 'asc');
      const configs = await SysMenuButton.find();
      const effectiveCodes = computeEffectiveButtonCodes(configs, [], buttons, menus);
      return {
        menuIds: menus.map((menu) => Number(menu.id)),
        menuCodes: menus.map((menu) => menu.code).filter((code): code is string => Boolean(code)),
        buttonCodes: [...new Set([...buttons.map((button) => button.code), ...effectiveCodes])],
      };
    }

    const roleIds = new Set(await this.getUserRoleIds(Number(user.id)));
    if (roleIds.size === 0) {
      // 无角色直接返回空权限，0 次角色菜单/按钮/菜单按钮查询
      return { menuIds: [], menuCodes: [], buttonCodes: [] };
    }

    // 按用户 roleIds 参数化 IN 精确过滤授权关系（实时查询，角色授权变更立即生效，无缓存脏读）
    const roleIdList = [...roleIds];
    const roleLinkPlaceholders = inPlaceholders(roleIdList);
    const roleMenuRows = rawQueryRows(
      await rawQuery(
        SysRoleMenu,
        `SELECT role_id, menu_id FROM \`sys_role_menu\` WHERE role_id IN (${roleLinkPlaceholders})`,
        roleIdList,
      ),
    );
    const grantedMenuIds = new Set(roleMenuRows.map((row) => Number(row.menu_id)));

    const roleButtonRows = rawQueryRows(
      await rawQuery(
        SysRoleButton,
        `SELECT role_id, button_id, config_id FROM \`sys_role_button\` WHERE role_id IN (${roleLinkPlaceholders})`,
        roleIdList,
      ),
    );
    const grantedConfigIds = new Set<number>();
    const legacyButtonIds = new Set<number>();
    for (const link of roleButtonRows) {
      if (link.config_id !== null && link.config_id !== undefined) {
        grantedConfigIds.add(Number(link.config_id));
      } else {
        legacyButtonIds.add(Number(link.button_id));
      }
    }

    const configIdList = [...grantedConfigIds];
    const configRows =
      configIdList.length === 0
        ? []
        : rawQueryRows(
            await rawQuery(
              SysMenuButton,
              `SELECT id, owner_type, owner_id, button_id FROM \`sys_menu_button\` WHERE id IN (${inPlaceholders(configIdList)})`,
              configIdList,
            ),
          );
    const grantedConfigs = configRows.map(
      (row) =>
        ({
          id: Number(row.id),
          ownerType: String(row.owner_type),
          ownerId: Number(row.owner_id),
          buttonId: Number(row.button_id),
        }) as unknown as SysMenuButton,
    );

    // 菜单与按钮定义为小型目录表；按钮目录按已授权 config/遗留 buttonIds 精确 IN 查询
    const menus = (await SysMenu.find().order('sort', 'asc').order('id', 'asc')).filter((menu) => !menu.isDeleted);
    const neededButtonIds = new Set<number>([...legacyButtonIds]);
    for (const config of grantedConfigs) neededButtonIds.add(Number(config.buttonId));
    const neededButtonIdList = [...neededButtonIds];
    const buttonRows =
      neededButtonIdList.length === 0
        ? []
        : rawQueryRows(
            await rawQuery(
              SysButton,
              `SELECT id, code, type FROM \`sys_button\` WHERE id IN (${inPlaceholders(neededButtonIdList)})`,
              neededButtonIdList,
            ),
          );
    const buttons = buttonRows.map(
      (row) => ({ id: Number(row.id), code: String(row.code), type: String(row.type) }) as unknown as SysButton,
    );
    const visibleMenus = menus.filter((menu) => grantedMenuIds.has(Number(menu.id)));
    const buttonCodes = computeEffectiveButtonCodes(grantedConfigs, [...legacyButtonIds], buttons, menus);

    return {
      menuIds: visibleMenus.map((menu) => Number(menu.id)),
      menuCodes: visibleMenus.map((menu) => menu.code).filter((code): code is string => Boolean(code)),
      buttonCodes,
    };
  }

  /** 当前用户是否拥有某按钮权限码（admin 始终为真；统一读取按角色按钮配置计算出的有效权限码） */
  async hasButtonCode(user: SysUser, code: string): Promise<boolean> {
    if (isSuperAdmin(user)) {
      return true;
    }
    const permissions = await this.getUserPermissions(user);
    return permissions.buttonCodes.includes(code);
  }

  /** 用户可访问的菜单 id 集合；返回 null 表示不受限（内置超管） */
  async getAccessibleMenuIds(user: SysUser): Promise<Set<number> | null> {
    if (isSuperAdmin(user)) {
      return null;
    }
    const { menuIds } = await this.getUserPermissions(user);
    return new Set(menuIds);
  }

  /** 用户是否拥有某内置菜单（按稳定 code）的菜单权限（admin 始终为真） */
  async canAccessMenuCode(user: SysUser, menuCode: string): Promise<boolean> {
    if (isSuperAdmin(user)) {
      return true;
    }
    const menu = await SysMenu.findOne({ code: menuCode });
    if (!menu || menu.isDeleted) {
      return false;
    }
    const accessible = await this.getAccessibleMenuIds(user);
    return accessible !== null && accessible.has(Number(menu.id));
  }

  /** 「发布管理」菜单权限（内置 code release-manage；admin 按菜单权限模型绕过） */
  async assertReleaseMenuPermission(user: SysUser): Promise<void> {
    await this.assertMenuCode(user, 'release-manage');
  }

  /** 「发布管理」固定按钮权限（共享内置应用按钮断言入口，非 admin 同时校验菜单权限与按钮权限码） */
  async assertReleaseButtonPermission(
    user: SysUser,
    action: 'publish' | 'switchVersion' | 'deleteVersion' | 'manageSsl' | 'configServer' | 'syncData',
  ): Promise<void> {
    await this.assertBuiltinAppButtonPermission(user, 'release-manage', action);
  }

  /**
   * 「发布管理」环境角色硬校验（LC_RUNTIME_ENV 必须在 allowedRoles 内）：
   * admin 不豁免，不满足抛 ApiError(403, ...)。
   */
  async assertReleaseRuntimeRole(user: SysUser, allowedRoles: RuntimeEnv[], message?: string): Promise<void> {
    void user;
    const runtimeEnv = getRuntimeEnv();
    if (allowedRoles.includes(runtimeEnv)) {
      return;
    }
    const defaultMessages: Record<RuntimeEnv, string> = {
      development: '仅开发环境实例可执行该操作',
      test: '仅测试环境实例可执行该操作',
      production: '仅生产环境实例可执行该操作',
    };
    const fallback =
      allowedRoles.length === 1
        ? defaultMessages[allowedRoles[0]]
        : `仅${allowedRoles.join(' / ')}环境实例可执行该操作`;
    throw new ApiError(403, message ?? fallback);
  }

  /** 校验用户拥有指定系统菜单的菜单权限；缺失时抛出 403 */
  async assertMenuCode(user: SysUser, menuCode: string): Promise<void> {
    if (await this.canAccessMenuCode(user, menuCode)) {
      return;
    }
    const menu = await SysMenu.findOne({ code: menuCode });
    throw new ApiError(403, `无权限访问「${menu && !menu.isDeleted ? menu.name : menuCode}」`);
  }

  /**
   * 校验内置应用固定按钮权限（admin 绕过）：用户须拥有该内置应用菜单权限（默认 requireMenu=true，
   * 缺失 403「无权限访问「…」」）与对应固定按钮权限码 `menu:<menuId>:<动作键>`（缺失 403 缺少按钮权限）。
   * 「个人中心」等仅按按钮码校验的接口可传 requireMenu=false（保持既有仅需登录的自助语义）。
   */
  async assertBuiltinAppButtonPermission(
    user: SysUser,
    menuCode: BuiltinAppMenuCode,
    action: BuiltinAppButtonAction,
    options: { requireMenu?: boolean } = {},
  ): Promise<void> {
    if (isSuperAdmin(user)) {
      return;
    }
    const menu = await SysMenu.findOne({ code: menuCode });
    if (!menu || menu.isDeleted) {
      throw new ApiError(403, '无权限执行该操作');
    }
    const menuId = Number(menu.id);
    const permissions = await this.getUserPermissions(user);
    if (options.requireMenu !== false && !permissions.menuIds.includes(menuId)) {
      throw new ApiError(403, `无权限访问「${menu.name}」`);
    }
    const code = menuButtonCode(menuId, action);
    if (!permissions.buttonCodes.includes(code)) {
      throw new ApiError(403, `无权限执行该操作（缺少按钮权限「${code}」）`);
    }
  }

  /**
   * 校验「用户管理」或「组织架构·用户」权限（admin 绕过；票 #49）：
   * - read（用户列表 / 用户表单候选项）：拥有 user-manage 菜单权限，
   *   或拥有 org-manage 菜单权限与固定按钮「用户」（`menu:<orgMenuId>:user`，组织架构用户弹窗）；
   * - add（新增用户）：拥有 user-manage 菜单权限与固定按钮 add，
   *   或拥有 org-manage 菜单权限与固定按钮「用户」。
   * 两者均不具备时返回 403（有 user-manage 菜单但缺 add 按钮时沿用缺少按钮权限文案）。
   */
  async assertUserManageOrOrgUserPermission(user: SysUser, action: 'read' | 'add'): Promise<void> {
    if (isSuperAdmin(user)) {
      return;
    }
    const permissions = await this.getUserPermissions(user);
    const menuRows = rawQueryRows(
      await rawQuery(SysMenu, 'SELECT id, code, name FROM `sys_menu` WHERE code IN (?, ?) AND is_deleted = 0', [
        'user-manage',
        'org-manage',
      ]),
    );
    const userMenu = menuRows.find((menu) => menu.code === 'user-manage');
    const userMenuId = userMenu ? Number(userMenu.id) : null;
    const hasUserManageMenu = userMenuId !== null && permissions.menuIds.includes(userMenuId);
    const orgMenu = menuRows.find((menu) => menu.code === 'org-manage');
    const orgMenuId = orgMenu ? Number(orgMenu.id) : null;
    const hasOrgUser =
      orgMenuId !== null &&
      permissions.menuIds.includes(orgMenuId) &&
      permissions.buttonCodes.includes(menuButtonCode(orgMenuId, 'user'));

    if (action === 'read') {
      if (hasUserManageMenu || hasOrgUser) {
        return;
      }
      throw new ApiError(403, `无权限访问「${userMenu?.name ?? 'user-manage'}」`);
    }
    if (
      hasUserManageMenu &&
      userMenuId !== null &&
      permissions.buttonCodes.includes(menuButtonCode(userMenuId, 'add'))
    ) {
      return;
    }
    if (hasOrgUser) {
      return;
    }
    if (hasUserManageMenu && userMenuId !== null) {
      throw new ApiError(403, `无权限执行该操作（缺少按钮权限「${menuButtonCode(userMenuId, 'add')}」）`);
    }
    throw new ApiError(403, `无权限访问「${userMenu?.name ?? 'user-manage'}」`);
  }

  /**
   * 部门成员关系读取/添加/移除权限（admin 绕过）：
   * 严格为组织架构菜单权限（org-manage）+ 组织架构固定按钮「用户」（menu:<orgMenuId>:user），
   * 不要求用户管理的 add/delete 按钮权限；用户管理菜单权限也不能兜底成员写权限。
   */
  async assertDepartmentMembershipPermission(user: SysUser): Promise<void> {
    await this.assertBuiltinAppButtonPermission(user, 'org-manage', 'user');
  }

  /**
   * 校验用户可读取表单定义：拥有「表单设计」菜单权限（form-design），
   * 拥有「工作台」菜单权限（flow-center：工作台与待办浮窗打开记录只读详情页按表单定义渲染），
   * 拥有指向该表单的表单类菜单权限（表单运行时打开表单窗口按定义渲染），
   * 或拥有指向某视图（该视图数据源为该表单）的视图类菜单权限（视图运行时打开主表单窗口）。
   */
  async assertCanViewForm(user: SysUser, rawFormId: unknown): Promise<void> {
    if (
      isSuperAdmin(user) ||
      (await this.canAccessMenuCode(user, 'form-design')) ||
      (await this.canAccessMenuCode(user, 'flow-center'))
    ) {
      return;
    }
    const formId = typeof rawFormId === 'number' ? rawFormId : Number(rawFormId);
    if (Number.isInteger(formId) && formId > 0) {
      const accessible = await this.getAccessibleMenuIds(user);
      if (accessible && accessible.size > 0) {
        const menus = (await SysMenu.find()).filter((menu) => !menu.isDeleted && accessible.has(Number(menu.id)));
        const canRunForm = menus.some(
          (menu) => menu.contentType === 'form' && menu.target !== null && Number(menu.target) === formId,
        );
        if (canRunForm) {
          return;
        }
        for (const menu of menus) {
          if (menu.contentType !== 'view' || menu.target === null) {
            continue;
          }
          const view = await ViewDef.findOne({ id: Number(menu.target) });
          if (view && !view.isDeleted && Number(view.formId) === formId) {
            return;
          }
        }
      }
    }
    const menu = await SysMenu.findOne({ code: 'form-design' });
    throw new ApiError(403, `无权限访问「${menu && !menu.isDeleted ? menu.name : 'form-design'}」`);
  }

  /**
   * 校验用户可读取视图定义（视图设计或视图运行时）：拥有「视图设计」菜单权限（view-design），
   * 或拥有指向该视图的视图类菜单权限（视图运行时按定义渲染列表）。与表单详情规则一致。
   */
  async assertCanViewView(user: SysUser, rawViewId: unknown): Promise<void> {
    await this.assertCanViewOwned(user, rawViewId, 'view-design', 'view');
  }

  /**
   * 校验用户可读取看板定义与聚合数据（看板设计或看板运行时）：拥有「看板设计」菜单权限（dashboard-design），
   * 或拥有指向该看板的看板类菜单权限（看板运行时按定义渲染图表并拉取数据）。与视图规则一致。
   */
  async assertCanViewDashboard(user: SysUser, rawDashboardId: unknown): Promise<void> {
    await this.assertCanViewOwned(user, rawDashboardId, 'dashboard-design', 'dashboard');
  }

  /**
   * 「设计或运行时」读取校验（视图 / 看板共用）：拥有内置设计菜单（designCode）权限，
   * 或拥有指向该目标（menu.contentType = contentType 且 menu.target = 目标 id）的菜单权限即允许；
   * 否则 403「无权限访问「…」」。
   */
  private async assertCanViewOwned(
    user: SysUser,
    rawId: unknown,
    designCode: string,
    contentType: 'view' | 'dashboard',
  ): Promise<void> {
    if (isSuperAdmin(user) || (await this.canAccessMenuCode(user, designCode))) {
      return;
    }
    const targetId = typeof rawId === 'number' ? rawId : Number(rawId);
    if (Number.isInteger(targetId) && targetId > 0) {
      const accessible = await this.getAccessibleMenuIds(user);
      if (accessible && accessible.size > 0) {
        const menus = (await SysMenu.find()).filter((menu) => !menu.isDeleted);
        const canRun = menus.some(
          (menu) =>
            accessible.has(Number(menu.id)) &&
            menu.contentType === contentType &&
            menu.target !== null &&
            Number(menu.target) === targetId,
        );
        if (canRun) {
          return;
        }
      }
    }
    const menu = await SysMenu.findOne({ code: designCode });
    throw new ApiError(403, `无权限访问「${menu && !menu.isDeleted ? menu.name : designCode}」`);
  }

  /**
   * 校验菜单入口访问：X-Menu-Id 须为合法正整数（否则 400「X-Menu-Id 不合法」）、
   * 菜单须存在（否则 403）且用户拥有该菜单权限（否则 403「无权限访问「…」」）。
   */
  private async resolveAccessibleMenu(rawMenuId: unknown, permissions: UserPermissions): Promise<SysMenu> {
    const menuId = typeof rawMenuId === 'number' ? rawMenuId : Number(rawMenuId);
    if (!Number.isInteger(menuId) || menuId <= 0) {
      throw new ApiError(400, 'X-Menu-Id 不合法');
    }
    const menu = await SysMenu.findOne({ id: menuId });
    if (!menu || menu.isDeleted) {
      throw new ApiError(403, '无权限执行该操作');
    }
    if (!permissions.menuIds.includes(menuId)) {
      throw new ApiError(403, `无权限访问「${menu.name}」`);
    }
    return menu;
  }

  /**
   * 校验业务动作的菜单按钮权限（提交审批 X-Menu-Id 由流程控制器调用）：
   * 普通用户须同时拥有该菜单的菜单权限与对应按钮权限码（menu:<menuId>:<action>）；admin 绕过。
   */
  async assertMenuButtonPermission(
    user: SysUser,
    rawMenuId: unknown,
    action: 'add' | 'edit' | 'delete' | 'submit',
  ): Promise<void> {
    if (isSuperAdmin(user)) {
      return;
    }
    const permissions = await this.getUserPermissions(user);
    const menu = await this.resolveAccessibleMenu(rawMenuId, permissions);
    const code = menuButtonCode(Number(menu.id), action);
    if (!permissions.buttonCodes.includes(code)) {
      throw new ApiError(403, `无权限执行该操作（缺少按钮权限「${code}」）`);
    }
  }

  /**
   * 校验业务记录写操作（新增/更新/删除）的入口菜单权限（表单记录控制器调用，X-Menu-Id 必填；admin 绕过）：
   * - X-Menu-Id 须为合法正整数，菜单须存在且用户拥有该菜单的菜单权限；
   * - 表单菜单入口：菜单类型为 form 且目标即该表单 → 允许（表单菜单无新增/编辑/删除按钮，菜单权限即可）；
   * - 视图菜单入口：菜单类型为 view、指向的视图未删除且其数据源即该表单 → 还须拥有按钮权限码
   *   menu:<menuId>:add|edit|delete（新增 add / 更新 edit / 删除 delete）；
   * - 其他情况（菜单类型不匹配 / 目标不是该表单 / 视图数据源不是该表单）一律 403。
   */
  async assertRecordActionPermission(
    user: SysUser,
    rawMenuId: unknown,
    rawFormId: unknown,
    action: 'add' | 'edit' | 'delete',
  ): Promise<void> {
    if (isSuperAdmin(user)) {
      return;
    }
    const permissions = await this.getUserPermissions(user);
    const menu = await this.resolveAccessibleMenu(rawMenuId, permissions);
    const formId = typeof rawFormId === 'number' ? rawFormId : Number(rawFormId);
    const menuTarget = menu.target === null || menu.target === undefined ? null : Number(menu.target);
    // 表单菜单入口：菜单权限即可（表单菜单入口没有新增/编辑/删除按钮）
    if (menu.contentType === 'form' && menuTarget !== null && Number.isInteger(formId) && menuTarget === formId) {
      return;
    }
    // 视图菜单入口：视图数据源须为该表单，并需对应按钮权限码 menu:<menuId>:add|edit|delete
    if (menu.contentType === 'view' && menuTarget !== null && menuTarget > 0) {
      const view = await ViewDef.findOne({ id: menuTarget });
      if (view && !view.isDeleted && Number.isInteger(formId) && Number(view.formId) === formId) {
        const code = menuButtonCode(Number(menu.id), action);
        if (!permissions.buttonCodes.includes(code)) {
          throw new ApiError(403, `无权限执行该操作（缺少按钮权限「${code}」）`);
        }
        return;
      }
    }
    throw new ApiError(403, '无权限执行该操作（该菜单不是此表单的记录操作入口）');
  }

  /**
   * 校验视图运行时动作（导出/导入/导入模板）的入口菜单与按钮权限（admin 绕过）：
   * - X-Menu-Id 须为合法正整数，菜单须存在且用户拥有该菜单的菜单权限；
   * - 菜单须为视图类菜单（contentType = view）且目标即该视图（视图存在且未删除）；
   * - 还须拥有按钮权限码 menu:<menuId>:<action>（export / import / importTemplate）。
   */
  async assertViewActionPermission(
    user: SysUser,
    rawMenuId: unknown,
    rawViewId: unknown,
    action: 'import' | 'export' | 'importTemplate',
  ): Promise<void> {
    if (isSuperAdmin(user)) {
      return;
    }
    const permissions = await this.getUserPermissions(user);
    const menu = await this.resolveAccessibleMenu(rawMenuId, permissions);
    const viewId = typeof rawViewId === 'number' ? rawViewId : Number(rawViewId);
    const menuTarget = menu.target === null || menu.target === undefined ? null : Number(menu.target);
    if (menu.contentType === 'view' && menuTarget !== null && menuTarget > 0 && Number.isInteger(viewId)) {
      const view = await ViewDef.findOne({ id: viewId });
      if (view && !view.isDeleted && menuTarget === Number(view.id)) {
        const code = menuButtonCode(Number(menu.id), action);
        if (!permissions.buttonCodes.includes(code)) {
          throw new ApiError(403, `无权限执行该操作（缺少按钮权限「${code}」）`);
        }
        return;
      }
    }
    throw new ApiError(403, '无权限执行该操作（该菜单不是此视图的操作入口）');
  }
}
