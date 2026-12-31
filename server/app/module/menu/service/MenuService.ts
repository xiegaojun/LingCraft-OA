import { AccessLevel, Inject, SingletonProto } from 'egg';
import { ApiError } from '../../../lib/api_response.ts';
import { isElementIconName } from '../../../lib/element-icons.ts';
import { isSvgIconName } from '../../../lib/svg-icons.ts';
import { paginate, parseBatchDeleteIds, type ListPage, type ListQuery } from '../../../lib/list_query.ts';
import { rawQuery } from '../../../lib/raw_query.ts';
import { parseTableSort, sortTableItems, type TableSortInput } from '../../../lib/table_sort.ts';
import { requireObject } from '../../../lib/validation.ts';
import { STANDARD_BUTTONS, SysButton } from '../../button/model/SysButton.ts';
import { DashboardDef } from '../../dashboard/model/DashboardDef.ts';
import { FileService } from '../../file/service/FileService.ts';
import { FormDef } from '../../form/model/FormDef.ts';
import { PermissionService } from '../../perm/service/PermissionService.ts';
import { menuButtonCode } from '../../perm/service/button_grants.ts';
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

/** 业务菜单可创建/切换的内容类型（看板类菜单无默认按钮） */
type CreatableContentType = 'external' | 'form' | 'view' | 'dashboard';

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
  return value === 'element' || value === 'svg' || value === 'image' ? value : 'text';
}

/** 解析入参图标类型：仅接受 text / element / svg / image */
function parseIconType(value: unknown): MenuIconType {
  if (value === 'text' || value === 'element' || value === 'svg' || value === 'image') {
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

  /** 未软删的全部菜单（按排序值升序，同值按 id 升序） */
  private async findActiveMenus(): Promise<SysMenu[]> {
    return (await this.SysMenu.find().order('sort', 'asc').order('id', 'asc')).filter((menu) => !menu.isDeleted);
  }

  /**
   * 全部菜单，按菜单排序值升序（同值按 id 升序）。
   * 访问控制由 MenuController 校验「应用管理」菜单权限（app-manage）。
   */
  async listAllMenus(): Promise<MenuItem[]> {
    const menus = await this.findActiveMenus();
    const targetNames = await this.loadTargetNames();
    return menus.map((menu) => this.toMenuItem(menu, targetNames));
  }

  /**
   * 菜单管理列表（统一分页形状）：按名称或内置 code 模糊搜索（忽略大小写），
   * 支持白名单列排序（默认 createdAt 倒序，最新在前），排序后再分页。
   */
  async listMenus(query: ListQuery, sortInput: TableSortInput = {}): Promise<ListPage<MenuItem>> {
    const sort = parseTableSort(sortInput, {
      fields: {
        id: '`sys_menu`.`id`',
        name: '`sys_menu`.`name`',
        sort: '`sys_menu`.`sort`',
        contentType: '`sys_menu`.`content_type`',
        isBuiltin: '`sys_menu`.`is_builtin`',
        createdAt: '`sys_menu`.`created_at`',
        updatedAt: '`sys_menu`.`updated_at`',
      },
      tiebreakers: ['`sys_menu`.`id`'],
    });
    const menus = await this.findActiveMenus();
    const keyword = query.keyword.toLowerCase();
    const filtered = keyword
      ? menus.filter(
          (menu) => menu.name.toLowerCase().includes(keyword) || (menu.code ?? '').toLowerCase().includes(keyword),
        )
      : menus;
    const sorted = sortTableItems(filtered, sort, {
      id: (menu) => Number(menu.id),
      name: (menu) => menu.name,
      sort: (menu) => Number(menu.sort),
      contentType: (menu) => menu.contentType,
      isBuiltin: (menu) => Boolean(menu.isBuiltin),
      createdAt: (menu) => menu.createdAt,
      updatedAt: (menu) => menu.updatedAt,
    });
    const targetNames = await this.loadTargetNames();
    return paginate(
      sorted.map((menu) => this.toMenuItem(menu, targetNames)),
      query,
    );
  }

  /**
   * 当前用户可见的菜单（桌面图标数据源），按菜单排序值升序（同值按 id 升序）。
   * 只返回用户拥有菜单权限的菜单（所有角色菜单权限的并集）；内置超管 admin 可见全部菜单。
   */
  async listVisibleMenus(user: SysUser): Promise<MenuItem[]> {
    const accessible = await this.permissionService.getAccessibleMenuIds(user);
    const menus = await this.findActiveMenus();
    const visible = accessible === null ? menus : menus.filter((menu) => accessible.has(Number(menu.id)));
    const targetNames = await this.loadTargetNames();
    return visible.map((menu) => this.toMenuItem(menu, targetNames));
  }

  /**
   * 新建菜单：支持外链（URL）、表单（目标表单 id）、视图（目标视图 id）与看板（目标看板 id）；
   * v3 起菜单自身不再有按钮配置：保存菜单不生成/改写/清空按钮配置；
   * v1 兼容：表单类菜单保留默认按钮 menu:<menuId>:submit，视图类菜单保留 menu:<menuId>:add/edit/delete。
   */
  async createMenu(input: unknown): Promise<MenuItem> {
    const payload = requireObject(input);
    const name = parseName(payload.name);
    const iconType = payload.iconType === undefined ? 'text' : parseIconType(payload.iconType);
    const icon = await this.parseIconForType(iconType, payload.icon);
    const sort = parseSort(payload.sort);
    const contentType = parseCreatableContentType(payload.contentType);
    const target = await this.resolveTarget(contentType, payload.target);

    const menu = await this.SysMenu.create({
      name,
      icon,
      iconType,
      sort,
      contentType,
      target,
      code: null,
      isBuiltin: false,
      isDeleted: false,
    });
    const menuId = Number(menu.id);
    await this.ensureDefaultButtons(menu, contentType);
    return this.getMenuItemOrThrow(menuId);
  }

  /**
   * 编辑菜单：名称/图标/排序对全部菜单可改；
   * 内置菜单（builtin）不可修改内容类型与目标；业务菜单支持外链/表单/视图/看板，保存时校验目标存在。
   * v3 起忽略旧客户端提交的 buttonConfigs（菜单自身不再有按钮配置），保存菜单不改写或清空已有按钮配置；
   * v1 兼容：表单/视图类菜单保存后确保存在默认按钮 menu:<menuId>:<action>（幂等）。
   */
  async updateMenu(rawId: unknown, input: unknown): Promise<MenuItem> {
    const id = parseMenuId(rawId);
    const menu = await this.SysMenu.findOne({ id });
    if (!menu || menu.isDeleted) {
      throw new ApiError(404, '菜单不存在');
    }
    const payload = requireObject(input);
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
      // v1 兼容：保存表单/视图类菜单时确保默认按钮存在（幂等）；不改写/清空菜单按钮配置
      await this.ensureDefaultButtons(menu, ensureContentType);
    }
    return this.getMenuItemOrThrow(menuId);
  }

  /**
   * 删除业务菜单（软删进入回收站）：内置菜单不可删除；保留其按钮配置与角色授权关系（恢复原样，彻底删除时清理）；
   * 被引用的表单/视图/看板定义不删除。
   */
  async deleteMenu(rawId: unknown, deletedBy: number): Promise<void> {
    const id = parseMenuId(rawId);
    const menu = await this.SysMenu.findOne({ id });
    if (!menu || menu.isDeleted) {
      throw new ApiError(404, '菜单不存在');
    }
    if (menu.isBuiltin) {
      throw new ApiError(400, '内置菜单不可删除');
    }
    await this.softDeleteMenu(Number(menu.id), deletedBy);
  }

  /**
   * 批量删除菜单（整批原子软删进入回收站）：先校验全部 id 存在且均为非内置菜单，任一不可删则整批失败并返回具体原因
   * （不存在的 id → 404「菜单不存在（ID：x）」；内置菜单 → 400「内置菜单「名称」不可删除」），
   * 校验通过后统一写入删除人/删除时间并保留按钮配置与角色授权。
   */
  async batchDeleteMenus(input: unknown, deletedBy: number): Promise<void> {
    const ids = parseBatchDeleteIds(input);
    const menus: SysMenu[] = [];
    for (const id of ids) {
      const menu = await this.SysMenu.findOne({ id });
      if (!menu || menu.isDeleted) {
        throw new ApiError(404, `菜单不存在（ID：${id}）`);
      }
      menus.push(menu);
    }
    const builtin = menus.find((menu) => menu.isBuiltin);
    if (builtin) {
      throw new ApiError(400, `内置菜单「${builtin.name}」不可删除`);
    }
    for (const menu of menus) {
      await this.softDeleteMenu(Number(menu.id), deletedBy);
    }
  }

  private async softDeleteMenu(menuId: number, deletedBy: number): Promise<void> {
    await rawQuery(
      this.SysMenu,
      'UPDATE `sys_menu` SET `is_deleted` = 1, `deleted_by` = ?, `deleted_at` = NOW(), `updated_at` = NOW() WHERE `id` = ? AND `is_deleted` = 0',
      [deletedBy, menuId],
    );
  }

  /** 按图标来源类型校验并规范化菜单图标：text=文字/emoji；element=Element Plus 图标名；svg=扁平彩色应用图标键；image=文件域图片直链 */
  private async parseIconForType(iconType: MenuIconType, value: unknown): Promise<string> {
    if (iconType === 'element') {
      const name = parseIcon(value);
      if (!isElementIconName(name)) {
        throw new ApiError(400, `不存在的 Element 图标：${name}`);
      }
      return name;
    }
    if (iconType === 'svg') {
      const name = parseIcon(value);
      if (!isSvgIconName(name)) {
        throw new ApiError(400, `不存在的扁平彩色图标：${name}`);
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

  /** v1 兼容：按内容类型幂等生成默认按钮（表单 → submit；视图 → add/edit/delete；看板/外链无默认按钮） */
  private async ensureDefaultButtons(menu: SysMenu, contentType: CreatableContentType): Promise<void> {
    if (contentType === 'form') {
      await this.ensureDefaultButton(menu, 'submit', '提交审批');
    } else if (contentType === 'view') {
      for (const button of [
        { action: 'add', name: '新增' },
        { action: 'edit', name: '编辑' },
        { action: 'delete', name: '删除' },
      ]) {
        await this.ensureDefaultButton(menu, button.action, button.name);
      }
    }
  }

  private async ensureDefaultButton(menu: SysMenu, action: string, name: string): Promise<void> {
    const menuId = Number(menu.id);
    const code = menuButtonCode(menuId, action);
    const existing = await SysButton.findOne({ code });
    if (existing) {
      return;
    }
    // v1 兼容：保留 menu:<menuId>:<action> 默认按钮（权限码与既有角色授权不变），并标记为内置标准按钮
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
    if (!menu || menu.isDeleted) {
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
