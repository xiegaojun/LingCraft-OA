import { AccessLevel, Inject, SingletonProto } from 'egg';
import { ApiError } from '../../../lib/api_response.ts';
import { isDuplicateKeyError } from '../../../lib/db_errors.ts';
import { paginate, parseBatchDeleteIds, type ListPage, type ListQuery } from '../../../lib/list_query.ts';
import { requireObject } from '../../../lib/validation.ts';
import { SysMenu } from '../../menu/model/SysMenu.ts';
import { SysRoleButton } from '../../role/model/SysRoleButton.ts';
import { SysButton } from '../model/SysButton.ts';

export interface ButtonItem {
  id: number;
  menuId: number;
  menuName: string;
  name: string;
  code: string;
  isDefault: boolean;
}

const NAME_MAX_LENGTH = 64;
const CODE_MAX_LENGTH = 128;
/** 权限码格式：<模块>:<动作>（可多段，如 menu:12:add），仅字母、数字、下划线、中划线与冒号 */
const PERMISSION_CODE_PATTERN = /^[A-Za-z0-9_-]+(?::[A-Za-z0-9_-]+)+$/;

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

@SingletonProto({ accessLevel: AccessLevel.PUBLIC })
export class ButtonService {
  @Inject()
  private readonly SysButton: typeof SysButton;

  @Inject()
  private readonly SysMenu: typeof SysMenu;

  /**
   * 按钮管理列表（统一分页形状，按 id 升序）：可按所属菜单筛选（`menuId`）；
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
    return buttons.map((button) => this.toButtonItem(button, menuNames.get(Number(button.menuId)) ?? ''));
  }

  /** 新增按钮：所属菜单须存在，权限码全系统唯一 */
  async createButton(input: unknown): Promise<ButtonItem> {
    const payload = requireObject(input);
    const menuId = parseMenuId(payload.menuId);
    const menu = await this.SysMenu.findOne({ id: menuId });
    if (!menu) {
      throw new ApiError(400, '所属菜单不存在');
    }
    const name = parseButtonName(payload.name);
    const code = parsePermissionCode(payload.code);
    await this.ensureCodeAvailable(code);

    try {
      const button = await this.SysButton.create({ menuId, name, code, isDefault: false });
      return this.toButtonItem(button, menu.name);
    } catch (error) {
      if (isDuplicateKeyError(error)) {
        throw new ApiError(400, `权限码「${code}」已存在`);
      }
      throw error;
    }
  }

  /** 编辑按钮：可修改所属菜单、名称与权限码；权限码仍须全系统唯一（排除自身） */
  async updateButton(rawId: unknown, input: unknown): Promise<ButtonItem> {
    const button = await this.findButtonOrThrow(rawId);
    const payload = requireObject(input);
    const changes: { menuId?: number; name?: string; code?: string } = {};

    if ('menuId' in payload) {
      const menuId = parseMenuId(payload.menuId);
      const menu = await this.SysMenu.findOne({ id: menuId });
      if (!menu) {
        throw new ApiError(400, '所属菜单不存在');
      }
      changes.menuId = menuId;
    }
    if ('name' in payload) {
      changes.name = parseButtonName(payload.name);
    }
    if ('code' in payload) {
      const code = parsePermissionCode(payload.code);
      await this.ensureCodeAvailable(code, Number(button.id));
      changes.code = code;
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

  /** 删除按钮：内置（默认）按钮不可删除；同时清理角色对该按钮的授权关系（角色本身保留） */
  async deleteButton(rawId: unknown): Promise<void> {
    const button = await this.findButtonOrThrow(rawId);
    if (button.isDefault) {
      throw new ApiError(400, `内置按钮「${button.name}」不可删除`);
    }
    await this.removeButtonCascade(button);
  }

  /**
   * 批量删除按钮（整批原子）：先校验全部 id 存在且均非内置（默认）按钮，
   * 任一不可删则整批失败并返回具体原因（不存在的 id → 404「按钮不存在（ID：x）」；
   * 内置按钮 → 400「内置按钮「名称」不可删除」），校验通过后再逐个清理角色授权并删除按钮。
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
    const builtin = buttons.find((button) => button.isDefault);
    if (builtin) {
      throw new ApiError(400, `内置按钮「${builtin.name}」不可删除`);
    }
    for (const button of buttons) {
      await this.removeButtonCascade(button);
    }
  }

  /** 清理角色授权关系并删除按钮（调用方须先完成全部业务校验） */
  private async removeButtonCascade(button: SysButton): Promise<void> {
    // 静态调用角色授权模型：避免 button 模块与 role 模块循环依赖（tegg 模块图不允许）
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
    const menu = await this.SysMenu.findOne({ id: Number(button.menuId) });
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
    return {
      id: Number(button.id),
      menuId: Number(button.menuId),
      menuName,
      name: button.name,
      code: button.code,
      isDefault: Boolean(button.isDefault),
    };
  }
}
