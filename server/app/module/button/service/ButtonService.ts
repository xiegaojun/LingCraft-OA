import { AccessLevel, Inject, SingletonProto } from 'egg';
import { ApiError } from '../../../lib/api_response.ts';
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

function requireObject(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new ApiError(400, '请求参数格式错误');
  }
  return input as Record<string, unknown>;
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

function isDuplicateKeyError(error: unknown): boolean {
  const err = error as { code?: string; errno?: number } | null;
  return err?.code === 'ER_DUP_ENTRY' || err?.errno === 1062;
}

@SingletonProto({ accessLevel: AccessLevel.PUBLIC })
export class ButtonService {
  @Inject()
  private readonly SysButton: typeof SysButton;

  @Inject()
  private readonly SysMenu: typeof SysMenu;

  /** 按钮列表（按 id 升序）；可按所属菜单筛选 */
  async listButtons(menuIdRaw?: unknown): Promise<ButtonItem[]> {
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

  /** 删除按钮：同时清理角色对该按钮的授权关系（角色本身保留） */
  async deleteButton(rawId: unknown): Promise<void> {
    const button = await this.findButtonOrThrow(rawId);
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
