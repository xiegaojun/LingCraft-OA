import { AccessLevel, Inject, SingletonProto } from 'egg';
import { ApiError } from '../../../lib/api_response.ts';
import { SysButton } from '../../button/model/SysButton.ts';
import { FormDef } from '../../form/model/FormDef.ts';
import { PermissionService } from '../../perm/service/PermissionService.ts';
import { SysRoleButton } from '../../role/model/SysRoleButton.ts';
import { SysRoleMenu } from '../../role/model/SysRoleMenu.ts';
import type { SysUser } from '../../auth/model/SysUser.ts';
import { SysMenu, type MenuContentType } from '../model/SysMenu.ts';

export interface MenuItem {
  id: number;
  name: string;
  icon: string;
  sort: number;
  contentType: MenuContentType;
  target: string | null;
  /** 目标名称：表单类型菜单为目标表单名称，其余为 null（便于菜单管理展示） */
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

/** 本票尚未接入的内容类型（随视图/看板票接入） */
const NOT_READY_CONTENT_TYPES: Record<string, string> = {
  view: '视图',
  dashboard: '看板',
};

type CreatableContentType = 'external' | 'form';

function requireObject(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new ApiError(400, '请求参数格式错误');
  }
  return input as Record<string, unknown>;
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

function parseSort(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < SORT_MIN || value > SORT_MAX) {
    throw new ApiError(400, '排序必须是整数');
  }
  return value;
}

/** 新建/编辑菜单接受外链与表单类型；视图/看板明确提示待接入 */
function parseCreatableContentType(value: unknown): CreatableContentType {
  if (value === 'external' || value === 'form') {
    return value;
  }
  if (value === 'builtin') {
    throw new ApiError(400, '内置内容类型不可创建');
  }
  if (typeof value === 'string' && NOT_READY_CONTENT_TYPES[value]) {
    throw new ApiError(400, `「${NOT_READY_CONTENT_TYPES[value]}」内容类型待接入，本版本仅支持外链与表单`);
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

/** 表单目标校验：目标为表单定义 id（数字或数字字符串），对应表单须存在且未软删 */
function parseFormTargetId(value: unknown): number {
  let id: number;
  if (typeof value === 'number') {
    id = value;
  } else if (typeof value === 'string' && value.trim() !== '' && /^\d+$/.test(value.trim())) {
    id = Number(value.trim());
  } else {
    throw new ApiError(400, '请选择目标表单');
  }
  if (!Number.isInteger(id) || id <= 0) {
    throw new ApiError(400, '请选择目标表单');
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
  private readonly permissionService: PermissionService;

  /**
   * 全部菜单（菜单管理列表），按菜单排序值升序（同值按 id 升序）。
   * 访问控制由 MenuController 校验「应用管理」菜单权限（app-manage）。
   */
  async listAllMenus(): Promise<MenuItem[]> {
    const menus = await this.SysMenu.find().order('sort', 'asc').order('id', 'asc');
    const formNames = await this.loadFormNames();
    return menus.map((menu) => this.toMenuItem(menu, formNames));
  }

  /**
   * 当前用户可见的菜单（桌面图标数据源），按菜单排序值升序（同值按 id 升序）。
   * 只返回用户拥有菜单权限的菜单（所有角色菜单权限的并集）；内置超管 admin 可见全部菜单。
   */
  async listVisibleMenus(user: SysUser): Promise<MenuItem[]> {
    const accessible = await this.permissionService.getAccessibleMenuIds(user);
    const menus = await this.SysMenu.find().order('sort', 'asc').order('id', 'asc');
    const visible = accessible === null ? menus : menus.filter((menu) => accessible.has(Number(menu.id)));
    const formNames = await this.loadFormNames();
    return visible.map((menu) => this.toMenuItem(menu, formNames));
  }

  /** 新建菜单：支持外链（URL）与表单（目标表单 id）；表单类菜单自动生成默认按钮 menu:<menuId>:submit */
  async createMenu(input: unknown): Promise<MenuItem> {
    const payload = requireObject(input);
    const name = parseName(payload.name);
    const icon = parseIcon(payload.icon);
    const sort = parseSort(payload.sort);
    const contentType = parseCreatableContentType(payload.contentType);
    const target = await this.resolveTarget(contentType, payload.target);

    const menu = await this.SysMenu.create({
      name,
      icon,
      sort,
      contentType,
      target,
      code: null,
      isBuiltin: false,
    });
    if (contentType === 'form') {
      await this.ensureDefaultFormButton(menu);
    }
    return this.getMenuItemOrThrow(Number(menu.id));
  }

  /**
   * 编辑菜单：名称/图标/排序对全部菜单可改；
   * 内置菜单（builtin）不可修改内容类型与目标；业务菜单支持外链/表单，保存时校验目标存在。
   * 表单类菜单保存后确保存在默认按钮 menu:<menuId>:submit。
   */
  async updateMenu(rawId: unknown, input: unknown): Promise<MenuItem> {
    const id = parseMenuId(rawId);
    const menu = await this.SysMenu.findOne({ id });
    if (!menu) {
      throw new ApiError(404, '菜单不存在');
    }
    const payload = requireObject(input);
    const changes: { name?: string; icon?: string; sort?: number; contentType?: MenuContentType; target?: string | null } =
      {};

    if ('name' in payload) {
      changes.name = parseName(payload.name);
    }
    if ('icon' in payload) {
      changes.icon = parseIcon(payload.icon);
    }
    if ('sort' in payload) {
      changes.sort = parseSort(payload.sort);
    }

    let ensureFormButton = false;
    if (menu.isBuiltin) {
      if ('contentType' in payload && payload.contentType !== 'builtin') {
        throw new ApiError(400, '内置菜单不可修改内容类型');
      }
      if ('target' in payload && payload.target !== null && payload.target !== undefined) {
        throw new ApiError(400, '内置菜单不可修改目标');
      }
    } else {
      let nextContentType: CreatableContentType =
        menu.contentType === 'form' ? 'form' : 'external';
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
      ensureFormButton = nextContentType === 'form';
    }

    if (Object.keys(changes).length > 0) {
      await this.SysMenu.update({ id: menu.id }, changes);
    }
    if (ensureFormButton) {
      // 保存表单类菜单时确保默认按钮 menu:<menuId>:submit 存在（幂等）
      await this.ensureDefaultFormButton(menu);
    }
    return this.getMenuItemOrThrow(Number(menu.id));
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
    const buttons = await SysButton.find({ menuId: id });
    for (const button of buttons) {
      // 静态调用角色授权模型：避免 menu 模块与 role 模块循环依赖（tegg 模块图不允许）
      await SysRoleButton.remove({ buttonId: Number(button.id) }, true);
    }
    await SysRoleMenu.remove({ menuId: id }, true);
    await SysButton.remove({ menuId: id }, true);
    await menu.remove(true);
  }

  /** 校验并规范化菜单目标（外链 URL / 表单 id → 字符串存储） */
  private async resolveTarget(contentType: CreatableContentType, value: unknown): Promise<string> {
    if (contentType === 'external') {
      return parseExternalTarget(value);
    }
    const formId = parseFormTargetId(value);
    const form = await this.FormDef.findOne({ id: formId });
    if (!form || form.isDeleted) {
      throw new ApiError(400, '目标表单不存在');
    }
    return String(formId);
  }

  /** 表单类菜单的默认按钮：权限码 menu:<menuId>:submit，名称「提交审批」，幂等（已存在则不重复创建） */
  private async ensureDefaultFormButton(menu: SysMenu): Promise<void> {
    const menuId = Number(menu.id);
    const code = `menu:${menuId}:submit`;
    const existing = await SysButton.findOne({ code });
    if (existing) {
      return;
    }
    await SysButton.create({
      menuId,
      name: DEFAULT_FORM_BUTTON_NAME,
      code,
      isDefault: true,
    });
  }

  private async loadFormNames(): Promise<Map<number, string>> {
    const forms = await this.FormDef.find();
    return new Map(forms.map((form) => [Number(form.id), form.name]));
  }

  private async getMenuItemOrThrow(id: number): Promise<MenuItem> {
    const menu = await this.SysMenu.findOne({ id });
    if (!menu) {
      throw new ApiError(404, '菜单不存在');
    }
    const formNames = menu.contentType === 'form' ? await this.loadFormNames() : undefined;
    return this.toMenuItem(menu, formNames);
  }

  private toMenuItem(menu: SysMenu, formNames?: Map<number, string>): MenuItem {
    let targetName: string | null = null;
    if (menu.contentType === 'form' && menu.target && formNames) {
      const formId = Number(menu.target);
      targetName = Number.isInteger(formId) ? (formNames.get(formId) ?? null) : null;
    }
    return {
      id: Number(menu.id),
      name: menu.name,
      icon: menu.icon,
      sort: Number(menu.sort),
      contentType: menu.contentType,
      target: menu.target ?? null,
      targetName,
      code: menu.code ?? null,
      isBuiltin: Boolean(menu.isBuiltin),
    };
  }
}
