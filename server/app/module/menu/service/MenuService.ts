import { AccessLevel, Inject, SingletonProto } from 'egg';
import { ApiError } from '../../../lib/api_response.ts';
import { isElementIconName } from '../../../lib/element-icons.ts';
import { paginate, parseBatchDeleteIds, type ListPage, type ListQuery } from '../../../lib/list_query.ts';
import { requireObject } from '../../../lib/validation.ts';
import {
  buildButtonItem,
  MENU_DEFAULT_BUTTON_ACTIONS,
  STANDARD_BUTTONS,
  SysButton,
  type ButtonItem,
  type ButtonPosition,
  type ButtonType,
} from '../../button/model/SysButton.ts';
import { SysMenuButton } from '../../button/model/SysMenuButton.ts';
import { DashboardDef } from '../../dashboard/model/DashboardDef.ts';
import { FileService } from '../../file/service/FileService.ts';
import { FormDef } from '../../form/model/FormDef.ts';
import { hasBuiltinAppFixedButtons, isBuiltinAppOnlyButtonDef } from '../../perm/lib/fixed_buttons.ts';
import { PermissionService } from '../../perm/service/PermissionService.ts';
import { SysRoleButton } from '../../role/model/SysRoleButton.ts';
import { SysRoleMenu } from '../../role/model/SysRoleMenu.ts';
import type { SysUser } from '../../auth/model/SysUser.ts';
import { ViewDef } from '../../view/model/ViewDef.ts';
import { SysMenu, type MenuContentType, type MenuIconType } from '../model/SysMenu.ts';

export interface MenuItem {
  id: number;
  name: string;
  icon: string;
  /** 图标来源类型：text（文字/emoji，缺省）/ element（Element Plus 图标名）/ image（文件域图片直链） */
  iconType: MenuIconType;
  sort: number;
  contentType: MenuContentType;
  target: string | null;
  /** 目标名称：表单类型菜单为目标表单名称，视图类型菜单为目标视图名称，看板类型菜单为目标看板名称，其余为 null（便于菜单管理展示） */
  targetName: string | null;
  code: string | null;
  isBuiltin: boolean;
}

const NAME_MAX_LENGTH = 64;
const ICON_MAX_LENGTH = 64;
const TARGET_MAX_LENGTH = 512;
const SORT_MIN = -2147483648;
const SORT_MAX = 2147483647;

/** 表单类菜单的默认按钮（提交审批） */
export const DEFAULT_FORM_BUTTON_NAME = '提交审批';

/** 视图类菜单的默认按钮：权限码 menu:<menuId>:<action>，名称依次为 新增/编辑/删除 */
export const DEFAULT_VIEW_BUTTONS: ReadonlyArray<{ action: 'add' | 'edit' | 'delete'; name: string }> = [
  { action: 'add', name: '新增' },
  { action: 'edit', name: '编辑' },
  { action: 'delete', name: '删除' },
];

/** 业务菜单可创建/切换的内容类型（看板类菜单无默认按钮） */
type CreatableContentType = 'external' | 'form' | 'view' | 'dashboard';

/** 菜单按钮配置项（API 返回项）：label/icon/position 为生效值（本地覆盖优先，否则取按钮定义） */
export interface MenuButtonConfigItem {
  id: number;
  ownerType: 'menu';
  ownerId: number;
  buttonId: number;
  buttonName: string;
  buttonCode: string;
  buttonIcon: string;
  buttonType: ButtonType;
  buttonBuiltin: boolean;
  label: string;
  icon: string;
  position: ButtonPosition;
  visible: boolean;
  sort: number;
}

/** 按钮配置入参（解析校验后） */
interface MenuButtonConfigInput {
  buttonId: number;
  label: string | null;
  icon: string | null;
  position: ButtonPosition | null;
  visible: boolean;
  sort: number;
}

const BUTTON_POSITIONS: readonly ButtonPosition[] = ['toolbar', 'row', 'formFooter', 'formInline', 'flowAction'];
const CONFIG_LABEL_MAX_LENGTH = 64;
const CONFIG_ICON_MAX_LENGTH = 64;
const CONFIG_SORT_MIN = -2147483648;
const CONFIG_SORT_MAX = 2147483647;

function parseConfigButtonId(value: unknown): number {
  const id = typeof value === 'string' && /^\d+$/.test(value.trim()) ? Number(value.trim()) : value;
  if (typeof id !== 'number' || !Number.isInteger(id) || id <= 0) {
    throw new ApiError(400, '按钮配置缺少按钮 ID');
  }
  return id;
}

function parseConfigLabel(value: unknown): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value !== 'string') {
    throw new ApiError(400, '按钮本地名称格式不正确');
  }
  const label = value.trim();
  if (!label) {
    return null;
  }
  if (label.length > CONFIG_LABEL_MAX_LENGTH) {
    throw new ApiError(400, `按钮本地名称不能超过 ${CONFIG_LABEL_MAX_LENGTH} 个字符`);
  }
  return label;
}

function parseConfigIcon(value: unknown): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value !== 'string') {
    throw new ApiError(400, '按钮图标格式不正确');
  }
  const icon = value.trim();
  if (!icon) {
    return null;
  }
  if (icon.length > CONFIG_ICON_MAX_LENGTH) {
    throw new ApiError(400, `按钮图标不能超过 ${CONFIG_ICON_MAX_LENGTH} 个字符`);
  }
  if (!isElementIconName(icon)) {
    throw new ApiError(400, `不存在的 Element 图标：${icon}`);
  }
  return icon;
}

function parseConfigPosition(value: unknown): ButtonPosition | null {
  if (value === null || value === undefined || value === '') {
    return null;
  }
  if (typeof value === 'string' && (BUTTON_POSITIONS as readonly string[]).includes(value)) {
    return value as ButtonPosition;
  }
  throw new ApiError(400, '不支持的按钮位置');
}

function parseConfigVisible(value: unknown): boolean {
  if (value === undefined) {
    return true;
  }
  if (typeof value !== 'boolean') {
    throw new ApiError(400, '是否显示必须是布尔值');
  }
  return value;
}

function parseConfigSort(value: unknown, index: number): number {
  if (value === undefined || value === null) {
    return (index + 1) * 10;
  }
  if (typeof value !== 'number' || !Number.isInteger(value) || value < CONFIG_SORT_MIN || value > CONFIG_SORT_MAX) {
    throw new ApiError(400, '排序必须是整数');
  }
  return value;
}

function parseMenuId(rawId: unknown): number {
  const id = typeof rawId === 'number' ? rawId : Number(rawId);
  if (!Number.isInteger(id) || id <= 0) {
    throw new ApiError(404, '菜单不存在');
  }
  return id;
}

function parseName(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new ApiError(400, '请输入菜单名称');
  }
  const name = value.trim();
  if (name.length > NAME_MAX_LENGTH) {
    throw new ApiError(400, `菜单名称不能超过 ${NAME_MAX_LENGTH} 个字符`);
  }
  return name;
}

function parseIcon(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new ApiError(400, '请输入菜单图标');
  }
  const icon = value.trim();
  if (icon.length > ICON_MAX_LENGTH) {
    throw new ApiError(400, `菜单图标不能超过 ${ICON_MAX_LENGTH} 个字符`);
  }
  return icon;
}

/** 读取旧数据/旧客户端的图标类型：缺失或非法值一律按 text 兼容 */
function normalizeIconType(value: unknown): MenuIconType {
  return value === 'element' || value === 'image' ? value : 'text';
}

/** 解析入参图标类型：仅接受 text / element / image */
function parseIconType(value: unknown): MenuIconType {
  if (value === 'text' || value === 'element' || value === 'image') {
    return value;
  }
  throw new ApiError(400, '不支持的图标类型');
}

function parseSort(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < SORT_MIN || value > SORT_MAX) {
    throw new ApiError(400, '排序必须是整数');
  }
  return value;
}

/** 新建/编辑菜单接受外链、表单、视图与看板类型 */
function parseCreatableContentType(value: unknown): CreatableContentType {
  if (value === 'external' || value === 'form' || value === 'view' || value === 'dashboard') {
    return value;
  }
  if (value === 'builtin') {
    throw new ApiError(400, '内置内容类型不可创建');
  }
  throw new ApiError(400, '不支持的内容类型');
}

/** 外链目标校验：必填且必须是合法的 http(s) URL */
function parseExternalTarget(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new ApiError(400, '外链菜单必须填写目标地址');
  }
  const target = value.trim();
  if (target.length > TARGET_MAX_LENGTH) {
    throw new ApiError(400, `外链目标地址不能超过 ${TARGET_MAX_LENGTH} 个字符`);
  }
  let url: URL;
  try {
    url = new URL(target);
  } catch {
    throw new ApiError(400, '外链目标必须是合法的 http(s) URL');
  }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || !url.hostname) {
    throw new ApiError(400, '外链目标必须是合法的 http(s) URL');
  }
  return target;
}

/** 目标定义 id（表单/视图）：数字或数字字符串 */
function parseTargetRefId(value: unknown, missingMessage: string): number {
  let id: number;
  if (typeof value === 'number') {
    id = value;
  } else if (typeof value === 'string' && value.trim() !== '' && /^\d+$/.test(value.trim())) {
    id = Number(value.trim());
  } else {
    throw new ApiError(400, missingMessage);
  }
  if (!Number.isInteger(id) || id <= 0) {
    throw new ApiError(400, missingMessage);
  }
  return id;
}

@SingletonProto({ accessLevel: AccessLevel.PUBLIC })
export class MenuService {
  @Inject()
  private readonly SysMenu: typeof SysMenu;

  @Inject()
  private readonly FormDef: typeof FormDef;

  @Inject()
  private readonly ViewDef: typeof ViewDef;

  @Inject()
  private readonly DashboardDef: typeof DashboardDef;

  @Inject()
  private readonly permissionService: PermissionService;

  @Inject()
  private readonly fileService: FileService;

  /**
   * 全部菜单（菜单管理列表），按菜单排序值升序（同值按 id 升序）。
   * 访问控制由 MenuController 校验「应用管理」菜单权限（app-manage）。
   */
  async listAllMenus(): Promise<MenuItem[]> {
    const menus = await this.SysMenu.find().order('sort', 'asc').order('id', 'asc');
    const targetNames = await this.loadTargetNames();
    return menus.map((menu) => this.toMenuItem(menu, targetNames));
  }

  /**
   * 菜单管理列表（统一分页形状）：按名称或内置 code 模糊搜索（忽略大小写），
   * 先按排序值升序（同值按 id 升序）排序再分页。
   */
  async listMenus(query: ListQuery): Promise<ListPage<MenuItem>> {
    const menus = await this.listAllMenus();
    const keyword = query.keyword.toLowerCase();
    const filtered = keyword
      ? menus.filter(
          (menu) => menu.name.toLowerCase().includes(keyword) || (menu.code ?? '').toLowerCase().includes(keyword),
        )
      : menus;
    return paginate(filtered, query);
  }

  /**
   * 当前用户可见的菜单（桌面图标数据源），按菜单排序值升序（同值按 id 升序）。
   * 只返回用户拥有菜单权限的菜单（所有角色菜单权限的并集）；内置超管 admin 可见全部菜单。
   */
  async listVisibleMenus(user: SysUser): Promise<MenuItem[]> {
    const accessible = await this.permissionService.getAccessibleMenuIds(user);
    const menus = await this.SysMenu.find().order('sort', 'asc').order('id', 'asc');
    const visible = accessible === null ? menus : menus.filter((menu) => accessible.has(Number(menu.id)));
    const targetNames = await this.loadTargetNames();
    return visible.map((menu) => this.toMenuItem(menu, targetNames));
  }

  /** 按钮目录（菜单按钮配置弹窗多选候选项）：全部按钮定义（排除 v1 遗留默认按钮），按排序值/id 升序 */
  async listButtonCatalog(): Promise<ButtonItem[]> {
    const buttons = await SysButton.find().order('sort', 'asc').order('id', 'asc');
    const menus = await this.SysMenu.find();
    const menuNames = new Map(menus.map((menu) => [Number(menu.id), menu.name]));
    return buttons
      .filter((button) => !(button.isDefault && button.menuId !== null) && !isBuiltinAppOnlyButtonDef(button))
      .map((button) =>
        buildButtonItem(button, button.menuId === null ? '' : (menuNames.get(Number(button.menuId)) ?? '')),
      );
  }

  /** 菜单的按钮配置列表（按排序值/id 升序；菜单不存在 404） */
  async listMenuButtonConfigs(rawId: unknown): Promise<MenuButtonConfigItem[]> {
    const id = parseMenuId(rawId);
    const menu = await this.SysMenu.findOne({ id });
    if (!menu) {
      throw new ApiError(404, '菜单不存在');
    }
    return this.loadMenuButtonConfigs(id);
  }

  /**
   * 新建菜单：支持外链（URL）、表单（目标表单 id）、视图（目标视图 id）与看板（目标看板 id）；
   * v1 兼容：表单类菜单自动生成默认按钮 menu:<menuId>:submit，视图类菜单自动生成 menu:<menuId>:add/edit/delete；
   * 按钮配置：可显式传入 buttonConfigs（含空数组）；未传时视图菜单默认带入 新增/编辑/删除/查看，表单菜单默认带入 提交/保存/保存草稿。
   */
  async createMenu(input: unknown): Promise<MenuItem> {
    const payload = requireObject(input);
    const name = parseName(payload.name);
    const iconType = payload.iconType === undefined ? 'text' : parseIconType(payload.iconType);
    const icon = await this.parseIconForType(iconType, payload.icon);
    const sort = parseSort(payload.sort);
    const contentType = parseCreatableContentType(payload.contentType);
    const target = await this.resolveTarget(contentType, payload.target);
    const hasButtonConfigs = 'buttonConfigs' in payload;
    const explicitConfigs = hasButtonConfigs ? await this.resolveMenuButtonConfigs(payload.buttonConfigs) : null;

    const menu = await this.SysMenu.create({
      name,
      icon,
      iconType,
      sort,
      contentType,
      target,
      code: null,
      isBuiltin: false,
    });
    const menuId = Number(menu.id);
    await this.ensureDefaultButtons(menu, contentType);
    if (explicitConfigs !== null) {
      await this.replaceMenuButtonConfigs(menuId, explicitConfigs);
    } else if (contentType === 'form' || contentType === 'view') {
      await this.applyDefaultMenuButtonConfigs(menuId, contentType);
    }
    return this.getMenuItemOrThrow(menuId);
  }

  /**
   * 编辑菜单：名称/图标/排序对全部菜单可改；
   * 内置菜单（builtin）不可修改内容类型与目标，可配置其按钮（含清空）；
   * 业务菜单支持外链/表单/视图/看板，保存时校验目标存在。
   * v1 兼容：表单类菜单保存后确保存在默认按钮 menu:<menuId>:submit；视图类菜单确保 menu:<menuId>:add/edit/delete；
   * 按钮配置：传入 buttonConfigs 时整体替换；切换内容类型且未传时按新类型补齐默认配置。
   */
  async updateMenu(rawId: unknown, input: unknown): Promise<MenuItem> {
    const id = parseMenuId(rawId);
    const menu = await this.SysMenu.findOne({ id });
    if (!menu) {
      throw new ApiError(404, '菜单不存在');
    }
    const payload = requireObject(input);
    const hasButtonConfigs = 'buttonConfigs' in payload;
    if (hasButtonConfigs && menu.isBuiltin && hasBuiltinAppFixedButtons(menu.code)) {
      throw new ApiError(400, '内置应用固定按钮不可修改');
    }
    const explicitConfigs = hasButtonConfigs ? await this.resolveMenuButtonConfigs(payload.buttonConfigs) : null;
    const changes: {
      name?: string;
      icon?: string;
      iconType?: MenuIconType;
      sort?: number;
      contentType?: MenuContentType;
      target?: string | null;
    } = {};

    if ('name' in payload) {
      changes.name = parseName(payload.name);
    }
    const currentIconType = normalizeIconType(menu.iconType);
    let nextIconType = currentIconType;
    if ('iconType' in payload) {
      nextIconType = parseIconType(payload.iconType);
      changes.iconType = nextIconType;
    }
    if ('icon' in payload) {
      changes.icon = await this.parseIconForType(nextIconType, payload.icon);
    } else if (nextIconType !== currentIconType) {
      // 仅切换图标类型：按新类型校验现有图标（不兼容则 400）
      changes.icon = await this.parseIconForType(nextIconType, menu.icon);
    }
    if ('sort' in payload) {
      changes.sort = parseSort(payload.sort);
    }

    let ensureContentType: CreatableContentType | null = null;
    let contentTypeChanged = false;
    if (menu.isBuiltin) {
      if ('contentType' in payload && payload.contentType !== 'builtin') {
        throw new ApiError(400, '内置菜单不可修改内容类型');
      }
      if ('target' in payload && payload.target !== null && payload.target !== undefined) {
        throw new ApiError(400, '内置菜单不可修改目标');
      }
    } else {
      let nextContentType: CreatableContentType =
        menu.contentType === 'form'
          ? 'form'
          : menu.contentType === 'view'
            ? 'view'
            : menu.contentType === 'dashboard'
              ? 'dashboard'
              : 'external';
      if ('contentType' in payload) {
        nextContentType = parseCreatableContentType(payload.contentType);
        changes.contentType = nextContentType;
      }
      const typeChanged = nextContentType !== menu.contentType;
      if ('contentType' in payload) {
        contentTypeChanged = typeChanged;
      }
      if ('target' in payload) {
        changes.target = await this.resolveTarget(nextContentType, payload.target);
      } else if (typeChanged) {
        // 切换内容类型但未提供新目标：按新类型校验失败并给出明确提示
        changes.target = await this.resolveTarget(nextContentType, null);
      } else if (nextContentType === 'external') {
        // 外链菜单编辑时目标必须保持为合法 URL
        parseExternalTarget(menu.target);
      }
      ensureContentType = nextContentType;
    }

    const menuId = Number(menu.id);
    if (Object.keys(changes).length > 0) {
      await this.SysMenu.update({ id: menu.id }, changes);
    }
    if (ensureContentType) {
      // 保存表单/视图类菜单时确保默认按钮存在（幂等）
      await this.ensureDefaultButtons(menu, ensureContentType);
    }
    if (explicitConfigs !== null) {
      await this.replaceMenuButtonConfigs(menuId, explicitConfigs);
    } else if (contentTypeChanged && (ensureContentType === 'form' || ensureContentType === 'view')) {
      await this.applyDefaultMenuButtonConfigs(menuId, ensureContentType);
    }
    return this.getMenuItemOrThrow(menuId);
  }

  /**
   * 删除菜单：内置菜单不可删除；删除业务菜单时级联清理其按钮，
   * 以及角色对该菜单与这些按钮的授权关系（角色本身保留）；被引用的表单/视图/看板定义不删除。
   */
  async deleteMenu(rawId: unknown): Promise<void> {
    const id = parseMenuId(rawId);
    const menu = await this.SysMenu.findOne({ id });
    if (!menu) {
      throw new ApiError(404, '菜单不存在');
    }
    if (menu.isBuiltin) {
      throw new ApiError(400, '内置菜单不可删除');
    }
    await this.removeMenuCascade(Number(menu.id));
  }

  /**
   * 批量删除菜单（整批原子）：先校验全部 id 存在且均为非内置菜单，任一不可删则整批失败并返回具体原因
   * （不存在的 id → 404「菜单不存在（ID：x）」；内置菜单 → 400「内置菜单「名称」不可删除」），
   * 校验通过后再逐个级联清理按钮与角色授权并删除菜单。
   */
  async batchDeleteMenus(input: unknown): Promise<void> {
    const ids = parseBatchDeleteIds(input);
    const menus: SysMenu[] = [];
    for (const id of ids) {
      const menu = await this.SysMenu.findOne({ id });
      if (!menu) {
        throw new ApiError(404, `菜单不存在（ID：${id}）`);
      }
      menus.push(menu);
    }
    const builtin = menus.find((menu) => menu.isBuiltin);
    if (builtin) {
      throw new ApiError(400, `内置菜单「${builtin.name}」不可删除`);
    }
    for (const menu of menus) {
      await this.removeMenuCascade(Number(menu.id));
    }
  }

  /** 级联删除非内置菜单：清理按钮配置、v1 菜单按钮与角色授权关系后删除菜单本身（调用方须先完成全部业务校验） */
  private async removeMenuCascade(id: number): Promise<void> {
    const removedConfigIds = new Set<number>();
    const menuConfigs = await SysMenuButton.find({ ownerType: 'menu', ownerId: id });
    for (const config of menuConfigs) {
      removedConfigIds.add(Number(config.id));
    }
    const buttons = await SysButton.find({ menuId: id });
    for (const button of buttons) {
      // 静态调用角色授权模型：避免 menu 模块与 role 模块循环依赖（tegg 模块图不允许）
      const buttonConfigs = await SysMenuButton.find({ buttonId: Number(button.id) });
      for (const config of buttonConfigs) {
        removedConfigIds.add(Number(config.id));
      }
      await SysMenuButton.remove({ buttonId: Number(button.id) }, true);
      await SysRoleButton.remove({ buttonId: Number(button.id) }, true);
    }
    for (const configId of removedConfigIds) {
      await SysRoleButton.remove({ configId }, true);
    }
    await SysMenuButton.remove({ ownerType: 'menu', ownerId: id }, true);
    await SysRoleMenu.remove({ menuId: id }, true);
    await SysButton.remove({ menuId: id }, true);
    await this.SysMenu.remove({ id }, true);
  }

  /** 按图标来源类型校验并规范化菜单图标：text=文字/emoji；element=Element Plus 图标名；image=文件域图片直链 */
  private async parseIconForType(iconType: MenuIconType, value: unknown): Promise<string> {
    if (iconType === 'element') {
      const name = parseIcon(value);
      if (!isElementIconName(name)) {
        throw new ApiError(400, `不存在的 Element 图标：${name}`);
      }
      return name;
    }
    if (iconType === 'image') {
      return this.fileService.normalizeImageFileUrl(value);
    }
    return parseIcon(value);
  }

  /** 校验并规范化菜单目标（外链 URL / 表单 id / 视图 id / 看板 id → 字符串存储） */
  private async resolveTarget(contentType: CreatableContentType, value: unknown): Promise<string> {
    if (contentType === 'external') {
      return parseExternalTarget(value);
    }
    if (contentType === 'view') {
      const viewId = parseTargetRefId(value, '请选择目标视图');
      const view = await this.ViewDef.findOne({ id: viewId });
      if (!view || view.isDeleted) {
        throw new ApiError(400, '目标视图不存在');
      }
      return String(viewId);
    }
    if (contentType === 'dashboard') {
      const dashboardId = parseTargetRefId(value, '请选择目标看板');
      const dashboard = await this.DashboardDef.findOne({ id: dashboardId });
      if (!dashboard || dashboard.isDeleted) {
        throw new ApiError(400, '目标看板不存在');
      }
      return String(dashboardId);
    }
    const formId = parseTargetRefId(value, '请选择目标表单');
    const form = await this.FormDef.findOne({ id: formId });
    if (!form || form.isDeleted) {
      throw new ApiError(400, '目标表单不存在');
    }
    return String(formId);
  }

  /** 按内容类型幂等生成默认按钮：表单 → submit；视图 → add/edit/delete；看板无默认按钮 */
  private async ensureDefaultButtons(menu: SysMenu, contentType: CreatableContentType): Promise<void> {
    if (contentType === 'form') {
      await this.ensureDefaultFormButton(menu);
    } else if (contentType === 'view') {
      await this.ensureDefaultViewButtons(menu);
    }
  }

  /** 表单类菜单的默认按钮：权限码 menu:<menuId>:submit，名称「提交审批」，幂等（已存在则不重复创建） */
  private async ensureDefaultFormButton(menu: SysMenu): Promise<void> {
    await this.ensureDefaultButton(menu, 'submit', DEFAULT_FORM_BUTTON_NAME);
  }

  /** 视图类菜单的默认按钮：menu:<menuId>:add/edit/delete（名称 新增/编辑/删除），幂等 */
  private async ensureDefaultViewButtons(menu: SysMenu): Promise<void> {
    for (const button of DEFAULT_VIEW_BUTTONS) {
      await this.ensureDefaultButton(menu, button.action, button.name);
    }
  }

  private async ensureDefaultButton(menu: SysMenu, action: string, name: string): Promise<void> {
    const menuId = Number(menu.id);
    const code = `menu:${menuId}:${action}`;
    const existing = await SysButton.findOne({ code });
    if (existing) {
      return;
    }
    // v1 兼容：保留 menu:<menuId>:<action> 按钮（权限码与既有角色授权不变），并标记为内置标准按钮
    const seed = STANDARD_BUTTONS.find((button) => button.action === action);
    await SysButton.create({
      menuId,
      name,
      code,
      isDefault: true,
      icon: seed?.icon ?? '',
      category: seed?.category ?? 'menu',
      position: seed?.position ?? 'toolbar',
      visible: true,
      type: 'standard',
      builtin: true,
      script: null,
      sort: seed?.sort ?? 0,
    });
  }

  /** 读取菜单按钮配置并关联按钮定义（生效值 = 本地覆盖 ?? 按钮定义默认值） */
  private async loadMenuButtonConfigs(menuId: number): Promise<MenuButtonConfigItem[]> {
    const configs = await SysMenuButton.find({ ownerType: 'menu', ownerId: menuId })
      .order('sort', 'asc')
      .order('id', 'asc');
    if (configs.length === 0) {
      return [];
    }
    const buttons = await SysButton.find();
    const buttonById = new Map(buttons.map((button) => [Number(button.id), button]));
    const items: MenuButtonConfigItem[] = [];
    for (const config of configs) {
      const button = buttonById.get(Number(config.buttonId));
      if (!button) {
        continue;
      }
      const buttonPosition = (BUTTON_POSITIONS as readonly string[]).includes(button.position)
        ? (button.position as ButtonPosition)
        : 'toolbar';
      items.push({
        id: Number(config.id),
        ownerType: 'menu',
        ownerId: menuId,
        buttonId: Number(button.id),
        buttonName: button.name,
        buttonCode: button.code,
        buttonIcon: button.icon ?? '',
        buttonType: button.type === 'standard' ? 'standard' : 'custom',
        buttonBuiltin: Boolean(button.builtin) || Boolean(button.isDefault),
        label: config.label ?? button.name,
        icon: config.icon ?? button.icon ?? '',
        position: config.position ?? buttonPosition,
        visible: Boolean(config.visible),
        sort: Number(config.sort),
      });
    }
    return items;
  }

  /** 解析按钮配置入参（结构与字段校验） */
  private parseMenuButtonConfigs(value: unknown): MenuButtonConfigInput[] {
    if (!Array.isArray(value)) {
      throw new ApiError(400, '按钮配置格式不正确');
    }
    const configs: MenuButtonConfigInput[] = [];
    const seen = new Set<number>();
    value.forEach((raw, index) => {
      if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
        throw new ApiError(400, '按钮配置格式不正确');
      }
      const item = raw as Record<string, unknown>;
      const buttonId = parseConfigButtonId(item.buttonId);
      if (seen.has(buttonId)) {
        throw new ApiError(400, '按钮配置中存在重复按钮');
      }
      seen.add(buttonId);
      configs.push({
        buttonId,
        label: parseConfigLabel(item.label),
        icon: parseConfigIcon(item.icon),
        position: parseConfigPosition(item.position),
        visible: parseConfigVisible(item.visible),
        sort: parseConfigSort(item.sort, index),
      });
    });
    return configs;
  }

  /** 解析并校验按钮配置引用的按钮均存在 */
  private async resolveMenuButtonConfigs(value: unknown): Promise<MenuButtonConfigInput[]> {
    const configs = this.parseMenuButtonConfigs(value);
    if (configs.length === 0) {
      return configs;
    }
    const buttons = await SysButton.find();
    const existingIds = new Set(buttons.map((button) => Number(button.id)));
    for (const config of configs) {
      if (!existingIds.has(config.buttonId)) {
        throw new ApiError(400, `按钮不存在（ID：${config.buttonId}）`);
      }
    }
    return configs;
  }

  /** 整体替换菜单按钮配置（调用方须先完成全部校验） */
  private async replaceMenuButtonConfigs(menuId: number, configs: MenuButtonConfigInput[]): Promise<void> {
    await SysMenuButton.remove({ ownerType: 'menu', ownerId: menuId }, true);
    for (const config of configs) {
      await SysMenuButton.create({
        ownerType: 'menu',
        ownerId: menuId,
        buttonId: config.buttonId,
        label: config.label,
        icon: config.icon,
        position: config.position,
        visible: config.visible,
        sort: config.sort,
      });
    }
  }

  /**
   * 按内容类型补齐默认按钮配置（幂等，不删除已有配置）：
   * 视图菜单带入 新增/编辑/删除/查看；表单菜单带入 提交/保存/保存草稿。
   * 引用的内置标准按钮定义不存在时跳过（旧测试库清空 sys_button 场景兼容）。
   */
  private async applyDefaultMenuButtonConfigs(menuId: number, contentType: 'form' | 'view'): Promise<void> {
    const actions = MENU_DEFAULT_BUTTON_ACTIONS[contentType];
    if (!actions || actions.length === 0) {
      return;
    }
    const defs = await SysButton.find();
    const byCode = new Map(defs.map((def) => [def.code, def]));
    const existing = await SysMenuButton.find({ ownerType: 'menu', ownerId: menuId });
    const existingButtonIds = new Set(existing.map((config) => Number(config.buttonId)));
    let index = 0;
    for (const action of actions) {
      index += 1;
      const def = byCode.get(`action:${action}`);
      if (!def || existingButtonIds.has(Number(def.id))) {
        continue;
      }
      await SysMenuButton.create({
        ownerType: 'menu',
        ownerId: menuId,
        buttonId: Number(def.id),
        label: null,
        icon: null,
        position: null,
        visible: true,
        sort: index * 10,
      });
    }
  }

  private async loadTargetNames(): Promise<{
    formNames: Map<number, string>;
    viewNames: Map<number, string>;
    dashboardNames: Map<number, string>;
  }> {
    const [forms, views, dashboards] = await Promise.all([
      this.FormDef.find(),
      this.ViewDef.find(),
      this.DashboardDef.find(),
    ]);
    return {
      formNames: new Map(forms.map((form) => [Number(form.id), form.name])),
      viewNames: new Map(views.map((view) => [Number(view.id), view.name])),
      dashboardNames: new Map(dashboards.map((dashboard) => [Number(dashboard.id), dashboard.name])),
    };
  }

  private async getMenuItemOrThrow(id: number): Promise<MenuItem> {
    const menu = await this.SysMenu.findOne({ id });
    if (!menu) {
      throw new ApiError(404, '菜单不存在');
    }
    const targetNames =
      menu.contentType === 'form' || menu.contentType === 'view' || menu.contentType === 'dashboard'
        ? await this.loadTargetNames()
        : undefined;
    return this.toMenuItem(menu, targetNames);
  }

  private toMenuItem(
    menu: SysMenu,
    targetNames?: {
      formNames: Map<number, string>;
      viewNames: Map<number, string>;
      dashboardNames: Map<number, string>;
    },
  ): MenuItem {
    let targetName: string | null = null;
    if (menu.target && targetNames) {
      const targetId = Number(menu.target);
      if (Number.isInteger(targetId)) {
        if (menu.contentType === 'form') {
          targetName = targetNames.formNames.get(targetId) ?? null;
        } else if (menu.contentType === 'view') {
          targetName = targetNames.viewNames.get(targetId) ?? null;
        } else if (menu.contentType === 'dashboard') {
          targetName = targetNames.dashboardNames.get(targetId) ?? null;
        }
      }
    }
    return {
      id: Number(menu.id),
      name: menu.name,
      icon: menu.icon,
      iconType: normalizeIconType(menu.iconType),
      sort: Number(menu.sort),
      contentType: menu.contentType,
      target: menu.target ?? null,
      targetName,
      code: menu.code ?? null,
      isBuiltin: Boolean(menu.isBuiltin),
    };
  }
}
