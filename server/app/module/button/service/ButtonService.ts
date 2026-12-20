import { AccessLevel, Inject, SingletonProto } from 'egg';
import { ApiError } from '../../../lib/api_response.ts';
import { isDuplicateKeyError } from '../../../lib/db_errors.ts';
import { isElementIconName } from '../../../lib/element-icons.ts';
import { paginate, parseBatchDeleteIds, type ListPage, type ListQuery } from '../../../lib/list_query.ts';
import { assertScriptSyntax } from '../../../lib/script.ts';
import { requireObject } from '../../../lib/validation.ts';
import { isBuiltinAppOnlyButtonDef } from '../../perm/lib/fixed_buttons.ts';
import { SysMenu } from '../../menu/model/SysMenu.ts';
import { SysRoleButton } from '../../role/model/SysRoleButton.ts';
import {
  buildButtonItem,
  SysButton,
  type ButtonCategory,
  type ButtonItem,
  type ButtonPosition,
  type ButtonType,
} from '../model/SysButton.ts';
import { SysMenuButton } from '../model/SysMenuButton.ts';

export type { ButtonItem };

const NAME_MAX_LENGTH = 64;
const CODE_MAX_LENGTH = 128;
const ICON_MAX_LENGTH = 64;
const SORT_MIN = -2147483648;
const SORT_MAX = 2147483647;
/** 权限码格式：<模块>:<动作>（可多段，如 menu:12:add），仅字母、数字、下划线、中划线与冒号 */
const PERMISSION_CODE_PATTERN = /^[A-Za-z0-9_-]+(?::[A-Za-z0-9_-]+)+$/;
/** 目录模型新增字段：请求体包含任一字段即按 v2 全局按钮目录语义处理（否则兼容 v1 菜单内按钮入参） */
const CATALOG_FIELDS = ['icon', 'category', 'position', 'visible', 'type', 'script', 'sort'] as const;

const BUTTON_CATEGORIES: readonly ButtonCategory[] = ['form', 'view', 'flow', 'menu'];
const BUTTON_POSITIONS: readonly ButtonPosition[] = ['toolbar', 'row', 'formFooter', 'formInline', 'flowAction'];
const BUTTON_TYPES: readonly ButtonType[] = ['standard', 'custom'];

interface ButtonChanges {
  menuId?: number | null;
  name?: string;
  code?: string;
  icon?: string;
  category?: ButtonCategory;
  position?: ButtonPosition;
  visible?: boolean;
  type?: ButtonType;
  script?: string | null;
  sort?: number;
}

function parseButtonName(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new ApiError(400, '请输入按钮名称');
  }
  const name = value.trim();
  if (name.length > NAME_MAX_LENGTH) {
    throw new ApiError(400, `按钮名称不能超过 ${NAME_MAX_LENGTH} 个字符`);
  }
  return name;
}

function parsePermissionCode(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new ApiError(400, '请输入权限码');
  }
  const code = value.trim();
  if (code.length > CODE_MAX_LENGTH) {
    throw new ApiError(400, `权限码不能超过 ${CODE_MAX_LENGTH} 个字符`);
  }
  if (!PERMISSION_CODE_PATTERN.test(code)) {
    throw new ApiError(400, '权限码格式应为 <模块>:<动作>，仅可包含字母、数字、下划线、中划线与冒号');
  }
  return code;
}

function parseMenuId(value: unknown): number {
  const menuId = typeof value === 'string' && value.trim() ? Number(value) : value;
  if (typeof menuId !== 'number' || !Number.isInteger(menuId) || menuId <= 0) {
    throw new ApiError(400, '请选择所属菜单');
  }
  return menuId;
}

function parseButtonIcon(value: unknown): string {
  if (value === null || value === undefined) {
    return '';
  }
  if (typeof value !== 'string') {
    throw new ApiError(400, '按钮图标格式不正确');
  }
  const icon = value.trim();
  if (icon === '') {
    return '';
  }
  if (icon.length > ICON_MAX_LENGTH) {
    throw new ApiError(400, `按钮图标不能超过 ${ICON_MAX_LENGTH} 个字符`);
  }
  if (!isElementIconName(icon)) {
    throw new ApiError(400, `不存在的 Element 图标：${icon}`);
  }
  return icon;
}

function parseButtonCategory(value: unknown): ButtonCategory {
  if (typeof value === 'string' && (BUTTON_CATEGORIES as readonly string[]).includes(value)) {
    return value as ButtonCategory;
  }
  throw new ApiError(400, '不支持的按钮所属');
}

function parseButtonPosition(value: unknown): ButtonPosition {
  if (typeof value === 'string' && (BUTTON_POSITIONS as readonly string[]).includes(value)) {
    return value as ButtonPosition;
  }
  throw new ApiError(400, '不支持的按钮位置');
}

function parseButtonType(value: unknown): ButtonType {
  if (typeof value === 'string' && (BUTTON_TYPES as readonly string[]).includes(value)) {
    return value as ButtonType;
  }
  throw new ApiError(400, '不支持的按钮类型');
}

function parseVisible(value: unknown): boolean {
  if (typeof value !== 'boolean') {
    throw new ApiError(400, '是否显示必须是布尔值');
  }
  return value;
}

function parseButtonSort(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < SORT_MIN || value > SORT_MAX) {
    throw new ApiError(400, '排序必须是整数');
  }
  return value;
}

/** 自定义按钮脚本：仅 custom 可填；保存时仅做语法编译校验（new Function 只编译不执行） */
function parseButtonScript(value: unknown, type: ButtonType): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value !== 'string') {
    throw new ApiError(400, '按钮脚本格式不正确');
  }
  const script = value.trim() === '' ? null : value;
  if (script === null) {
    return null;
  }
  if (type !== 'custom') {
    throw new ApiError(400, '仅自定义按钮可配置脚本');
  }
  assertScriptSyntax(script, '自定义按钮脚本');
  return script;
}

@SingletonProto({ accessLevel: AccessLevel.PUBLIC })
export class ButtonService {
  @Inject()
  private readonly SysButton: typeof SysButton;

  @Inject()
  private readonly SysMenu: typeof SysMenu;

  /**
   * 按钮管理列表（统一分页形状，按 id 升序）：可按所属菜单筛选（`menuId`，v1 兼容）；
   * `keyword` 按按钮名称/权限码/所属菜单名称模糊搜索（忽略大小写与首尾空白）；未传分页参数按默认分页返回。
   */
  async listButtons(query: ListQuery, menuIdRaw?: unknown): Promise<ListPage<ButtonItem>> {
    const buttons = await this.listAllButtons(menuIdRaw);
    const keyword = query.keyword.toLowerCase();
    const filtered = keyword
      ? buttons.filter((button) =>
          [button.name, button.code, button.menuName].some((field) => field.toLowerCase().includes(keyword)),
        )
      : buttons;
    return paginate(filtered, query);
  }

  /** 全部按钮（按 id 升序，可按所属菜单筛选；供角色授权候选项等内部调用） */
  async listAllButtons(menuIdRaw?: unknown): Promise<ButtonItem[]> {
    let buttons: SysButton[];
    if (menuIdRaw === undefined || menuIdRaw === '') {
      buttons = await this.SysButton.find().order('id', 'asc');
    } else {
      const menuId = parseMenuId(menuIdRaw);
      buttons = await this.SysButton.find({ menuId }).order('id', 'asc');
    }
    const menus = await this.SysMenu.find();
    const menuNames = new Map(menus.map((menu) => [Number(menu.id), menu.name]));
    return buttons
      .filter((button) => !isBuiltinAppOnlyButtonDef(button))
      .map((button) =>
        this.toButtonItem(button, button.menuId === null ? '' : (menuNames.get(Number(button.menuId)) ?? '')),
      );
  }

  /**
   * 按钮目录（表单设计器选择按钮、运行时解析按钮定义用）：全部按钮定义（排除 v1 遗留默认按钮），
   * 按排序值升序（同值按 id 升序）。
   */
  async listCatalogButtons(): Promise<ButtonItem[]> {
    const buttons = await this.SysButton.find().order('sort', 'asc').order('id', 'asc');
    const menus = await this.SysMenu.find();
    const menuNames = new Map(menus.map((menu) => [Number(menu.id), menu.name]));
    return buttons
      .filter((button) => !(button.isDefault && button.menuId !== null) && !isBuiltinAppOnlyButtonDef(button))
      .map((button) =>
        this.toButtonItem(button, button.menuId === null ? '' : (menuNames.get(Number(button.menuId)) ?? '')),
      );
  }

  /**
   * 新增按钮定义（全局按钮目录）：
   * - v2 入参：名称、权限码（全系统唯一，`<模块>:<动作>`）、所属/位置/图标/是否显示/类型/脚本/排序；可不传 menuId；
   * - v1 兼容入参（仅含 menuId/name/code）：沿用「所属菜单必填」校验，按自定义按钮创建并记录遗留 menuId。
   */
  async createButton(input: unknown): Promise<ButtonItem> {
    const payload = requireObject(input);
    const legacyPayload = !CATALOG_FIELDS.some((key) => key in payload);

    let menu: SysMenu | null = null;
    let menuId: number | null = null;
    if (
      legacyPayload ||
      ('menuId' in payload && payload.menuId !== null && payload.menuId !== undefined && payload.menuId !== '')
    ) {
      const parsedMenuId = parseMenuId(payload.menuId);
      menu = await this.SysMenu.findOne({ id: parsedMenuId });
      if (!menu) {
        throw new ApiError(400, '所属菜单不存在');
      }
      menuId = parsedMenuId;
    }

    const name = parseButtonName(payload.name);
    const code = parsePermissionCode(payload.code);
    await this.ensureCodeAvailable(code);

    const defaults = legacyPayload
      ? {
          type: 'custom' as ButtonType,
          icon: '',
          category: 'menu' as ButtonCategory,
          position: 'toolbar' as ButtonPosition,
          visible: true,
          sort: 0,
        }
      : {
          type: 'type' in payload ? parseButtonType(payload.type) : ('custom' as ButtonType),
          icon: 'icon' in payload ? parseButtonIcon(payload.icon) : '',
          category: 'category' in payload ? parseButtonCategory(payload.category) : ('menu' as ButtonCategory),
          position: 'position' in payload ? parseButtonPosition(payload.position) : ('toolbar' as ButtonPosition),
          visible: 'visible' in payload ? parseVisible(payload.visible) : true,
          sort: 'sort' in payload ? parseButtonSort(payload.sort) : 0,
        };
    const script = parseButtonScript(payload.script, defaults.type);

    try {
      const button = await this.SysButton.create({
        menuId,
        name,
        code,
        isDefault: false,
        icon: defaults.icon,
        category: defaults.category,
        position: defaults.position,
        visible: defaults.visible,
        type: defaults.type,
        builtin: false,
        script,
        sort: defaults.sort,
      });
      if (legacyPayload && menuId !== null) {
        // v1 兼容：菜单内按钮同步生成菜单按钮配置，纳入两层按钮模型的授权树与迁移映射
        await SysMenuButton.create({
          ownerType: 'menu',
          ownerId: menuId,
          buttonId: Number(button.id),
          label: null,
          icon: null,
          position: null,
          visible: true,
          sort: defaults.sort,
        });
      }
      return this.toButtonItem(button, menu?.name ?? '');
    } catch (error) {
      if (isDuplicateKeyError(error)) {
        throw new ApiError(400, `权限码「${code}」已存在`);
      }
      throw error;
    }
  }

  /**
   * 编辑按钮定义：可修改名称、权限码（仍须全系统唯一，排除自身）与目录字段；
   * 内置标准按钮仅可修改名称/图标/是否显示/位置，其余字段（权限码/类型/所属/脚本/关联）不可变更。
   */
  async updateButton(rawId: unknown, input: unknown): Promise<ButtonItem> {
    const button = await this.findButtonOrThrow(rawId);
    const payload = requireObject(input);
    const builtin = Boolean(button.builtin) || Boolean(button.isDefault);
    const changes: ButtonChanges = {};

    if ('menuId' in payload && payload.menuId !== null && payload.menuId !== undefined && payload.menuId !== '') {
      const menuId = parseMenuId(payload.menuId);
      const menu = await this.SysMenu.findOne({ id: menuId });
      if (!menu) {
        throw new ApiError(400, '所属菜单不存在');
      }
      if (builtin && Number(button.menuId) !== menuId) {
        throw new ApiError(400, '内置标准按钮仅可修改名称、图标、是否显示与位置');
      }
      if (Number(button.menuId) !== menuId) {
        changes.menuId = menuId;
      }
    }
    if ('name' in payload) {
      changes.name = parseButtonName(payload.name);
    }

    const currentType: ButtonType = button.type === 'standard' ? 'standard' : 'custom';
    let nextType: ButtonType = currentType;
    if ('type' in payload) {
      nextType = parseButtonType(payload.type);
      if (builtin && nextType !== 'standard') {
        throw new ApiError(400, '内置标准按钮不可修改按钮类型');
      }
      if (nextType !== currentType) {
        changes.type = nextType;
      }
    }

    if ('code' in payload) {
      const code = parsePermissionCode(payload.code);
      if (builtin && code !== button.code) {
        throw new ApiError(400, '内置标准按钮不可修改权限码');
      }
      if (code !== button.code) {
        await this.ensureCodeAvailable(code, Number(button.id));
        changes.code = code;
      }
    }
    if ('category' in payload) {
      const category = parseButtonCategory(payload.category);
      if (builtin && category !== button.category) {
        throw new ApiError(400, '内置标准按钮不可修改所属');
      }
      changes.category = category;
    }
    if ('position' in payload) {
      changes.position = parseButtonPosition(payload.position);
    }
    if ('visible' in payload) {
      changes.visible = parseVisible(payload.visible);
    }
    if ('icon' in payload) {
      changes.icon = parseButtonIcon(payload.icon);
    }
    if ('sort' in payload) {
      const sort = parseButtonSort(payload.sort);
      if (builtin && sort !== Number(button.sort)) {
        throw new ApiError(400, '内置标准按钮仅可修改名称、图标、是否显示与位置');
      }
      changes.sort = sort;
    }
    if ('script' in payload) {
      const script = parseButtonScript(payload.script, nextType);
      if (builtin && script !== null) {
        throw new ApiError(400, '内置标准按钮不可配置脚本');
      }
      changes.script = script;
    } else if (nextType !== 'custom' && button.script) {
      // 由自定义改为标准时清空仅自定义可用的脚本
      changes.script = null;
    }

    if (Object.keys(changes).length > 0) {
      try {
        await this.SysButton.update({ id: button.id }, changes);
      } catch (error) {
        if (isDuplicateKeyError(error)) {
          throw new ApiError(400, `权限码「${String(payload.code).trim()}」已存在`);
        }
        throw error;
      }
    }
    return this.getButtonItemOrThrow(Number(button.id));
  }

  /** 删除按钮：内置按钮不可删除；同时清理角色对该按钮的授权关系（角色本身保留） */
  async deleteButton(rawId: unknown): Promise<void> {
    const button = await this.findButtonOrThrow(rawId);
    if (button.builtin || button.isDefault) {
      throw new ApiError(400, `内置按钮「${button.name}」不可删除`);
    }
    await this.removeButtonCascade(button);
  }

  /**
   * 批量删除按钮（整批原子）：先校验全部 id 存在且均非内置按钮，
   * 任一不可删则整批失败并返回具体原因（不存在的 id → 404「按钮不存在（ID：x）」；
   * 内置按钮 → 400「内置按钮「名称」不可删除」），校验通过后再逐个清理授权并删除按钮。
   */
  async batchDeleteButtons(input: unknown): Promise<void> {
    const ids = parseBatchDeleteIds(input);
    const buttons: SysButton[] = [];
    for (const id of ids) {
      const button = await this.SysButton.findOne({ id });
      if (!button) {
        throw new ApiError(404, `按钮不存在（ID：${id}）`);
      }
      buttons.push(button);
    }
    const builtin = buttons.find((button) => button.builtin || button.isDefault);
    if (builtin) {
      throw new ApiError(400, `内置按钮「${builtin.name}」不可删除`);
    }
    for (const button of buttons) {
      await this.removeButtonCascade(button);
    }
  }

  /** 清理按钮配置/角色授权关系并删除按钮（调用方须先完成全部业务校验） */
  private async removeButtonCascade(button: SysButton): Promise<void> {
    // 静态调用角色授权模型：避免 button 模块与 role 模块循环依赖（tegg 模块图不允许）
    const configs = await SysMenuButton.find({ buttonId: Number(button.id) });
    for (const config of configs) {
      await SysRoleButton.remove({ configId: Number(config.id) }, true);
    }
    await SysMenuButton.remove({ buttonId: Number(button.id) }, true);
    await SysRoleButton.remove({ buttonId: Number(button.id) }, true);
    await button.remove(true);
  }

  private async findButtonOrThrow(rawId: unknown): Promise<SysButton> {
    const id = typeof rawId === 'number' ? rawId : Number(rawId);
    if (!Number.isInteger(id) || id <= 0) {
      throw new ApiError(404, '按钮不存在');
    }
    const button = await this.SysButton.findOne({ id });
    if (!button) {
      throw new ApiError(404, '按钮不存在');
    }
    return button;
  }

  private async getButtonItemOrThrow(id: number): Promise<ButtonItem> {
    const button = await this.SysButton.findOne({ id });
    if (!button) {
      throw new ApiError(404, '按钮不存在');
    }
    const menu = button.menuId === null ? null : await this.SysMenu.findOne({ id: Number(button.menuId) });
    return this.toButtonItem(button, menu?.name ?? '');
  }

  /** 权限码全系统唯一校验（可用 `excludeId` 排除按钮自身） */
  private async ensureCodeAvailable(code: string, excludeId?: number): Promise<void> {
    const existing = await this.SysButton.findOne({ code });
    if (existing && Number(existing.id) !== excludeId) {
      throw new ApiError(400, `权限码「${code}」已存在`);
    }
  }

  private toButtonItem(button: SysButton, menuName: string): ButtonItem {
    return buildButtonItem(button, menuName);
  }
}
