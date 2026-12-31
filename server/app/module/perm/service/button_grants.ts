import { ApiError } from '../../../lib/api_response.ts';
import { parseInlineCustomButtonCode } from '../../../lib/button_codes.ts';
import { SysButton } from '../../button/model/SysButton.ts';
import { SysMenuButton } from '../../button/model/SysMenuButton.ts';
import { SysMenu } from '../../menu/model/SysMenu.ts';
import { SysRoleButton } from '../../role/model/SysRoleButton.ts';

/** 角色按钮授权行（兼容 v1 字段）：configId 为新授权点（按钮配置 id），null 表示尚未映射的 v1 按钮定义授权 */
export interface ButtonGrantDescriptor {
  /** 按钮定义 id（v1 兼容字段） */
  buttonId: number;
  /** 按钮配置 id（新授权点；遗留未映射授权行为 null） */
  configId: number | null;
}

/**
 * 标准按钮的动作键：内置标准按钮 `action:<action>`、内置应用固定按钮 `app:<action>`
 * 或 v1 遗留默认按钮 `menu:<menuId>:<action>`；非标准按钮或无法识别格式返回 null。
 */
export function standardButtonAction(button: Pick<SysButton, 'type' | 'code'>): string | null {
  if (button.type !== 'standard') {
    return null;
  }
  const match = /^(?:action|app|menu:\d+):([A-Za-z0-9_-]+)$/.exec(button.code);
  return match ? match[1] : null;
}

/** 标准按钮动作键映射到权限动作键：批量删除与删除共用权限码 `menu:<menuId>:delete`（角色树不单列） */
export function permissionActionOf(action: string): string {
  return action === 'batchDelete' ? 'delete' : action;
}

/** 标准按钮在某菜单上下文中的有效权限码 `menu:<menuId>:<动作键>`（全系统统一拼装入口；批量删除映射为 delete） */
export function menuButtonCode(menuId: number, action: string): string {
  return `menu:${menuId}:${permissionActionOf(action)}`;
}

/** 视图内联自定义按钮在某菜单上下文中的有效权限码 `menu:<menuId>:custom:<按钮键>`；无菜单上下文退回 `custom:<按钮键>` */
export function customButtonCode(menuId: number | null, key: string): string {
  return menuId === null ? `custom:${key}` : `menu:${menuId}:custom:${key}`;
}

/**
 * 按钮配置在某菜单上下文中的有效权限码：
 * - 标准按钮：沿用 `menu:<menuId>:<动作键>`；无菜单上下文（menuId 为 null，如无菜单参数的视图按钮）退回按钮定义 code；
 * - 视图内联自定义按钮（内部定义码 `custom:view:<viewId>:<key>`）：`menu:<menuId>:custom:<按钮键>`；
 * - 旧自定义按钮：按钮定义上的 `<模块>:<动作>`（与菜单无关，授予任一引用它的菜单配置即获得）。
 */
export function effectiveButtonCode(button: Pick<SysButton, 'type' | 'code'>, menuId: number | null): string {
  const action = standardButtonAction(button);
  if (action !== null) {
    return menuId === null ? button.code : menuButtonCode(menuId, action);
  }
  const inline = parseInlineCustomButtonCode(button.code);
  if (inline !== null) {
    return customButtonCode(menuId, inline.key);
  }
  return button.code;
}

/**
 * 按钮配置关联的菜单（授权树归属与有效权限码上下文）：
 * - ownerType=menu：该菜单自身；
 * - ownerType=form/view：目标为该表单/视图定义的全部菜单；
 * - ownerType=flow：流程按钮面向任务处理人，不参与角色按钮授权（返回空）。
 */
export function resolveConfigMenus(config: Pick<SysMenuButton, 'ownerType' | 'ownerId'>, menus: SysMenu[]): SysMenu[] {
  if (config.ownerType === 'menu') {
    const menuId = Number(config.ownerId);
    return menus.filter((menu) => Number(menu.id) === menuId);
  }
  if (config.ownerType === 'form' || config.ownerType === 'view') {
    const ownerId = Number(config.ownerId);
    const contentType = config.ownerType;
    return menus.filter(
      (menu) =>
        menu.contentType === contentType &&
        menu.target !== null &&
        menu.target !== undefined &&
        Number(menu.target) === ownerId,
    );
  }
  return [];
}

/** 有效权限码计算条目（用于稳定排序：按钮定义 id 升序、同定义按菜单 id 升序） */
interface EffectiveCodeEntry {
  buttonId: number;
  menuId: number;
  code: string;
}

/**
 * 由已授予的按钮配置与遗留 v1 按钮授权行计算有效按钮权限码（去重；按按钮定义 id、菜单 id 升序）：
 * - 按钮配置：标准按钮按菜单上下文生成 `menu:<menuId>:<action>`；自定义按钮取定义 code（多菜单引用去重后只出现一次）；
 * - 流程按钮配置（ownerType=flow）与不存在的按钮定义忽略；
 * - 遗留授权行（configId=null）沿用旧语义直接取按钮定义 code（兼容既有 `menu:<menuId>:<action>` 权限码）。
 */
export function computeEffectiveButtonCodes(
  grantedConfigs: SysMenuButton[],
  legacyButtonIds: number[],
  buttons: SysButton[],
  menus: SysMenu[],
): string[] {
  const buttonById = new Map(buttons.map((button) => [Number(button.id), button]));
  const entries: EffectiveCodeEntry[] = [];
  for (const config of grantedConfigs) {
    if (config.ownerType === 'flow') {
      continue;
    }
    const button = buttonById.get(Number(config.buttonId));
    if (!button) {
      continue;
    }
    const action = standardButtonAction(button);
    if (action === null) {
      const inline = parseInlineCustomButtonCode(button.code);
      if (inline !== null) {
        for (const menu of resolveConfigMenus(config, menus)) {
          const menuId = Number(menu.id);
          entries.push({ buttonId: Number(button.id), menuId, code: customButtonCode(menuId, inline.key) });
        }
        continue;
      }
      entries.push({ buttonId: Number(button.id), menuId: 0, code: button.code });
      continue;
    }
    const configMenus = resolveConfigMenus(config, menus);
    for (const menu of configMenus) {
      const menuId = Number(menu.id);
      entries.push({ buttonId: Number(button.id), menuId, code: menuButtonCode(menuId, action) });
    }
  }
  for (const buttonId of legacyButtonIds) {
    const button = buttonById.get(buttonId);
    if (button) {
      entries.push({ buttonId, menuId: 0, code: button.code });
    }
  }
  entries.sort((a, b) => a.buttonId - b.buttonId || a.menuId - b.menuId || a.code.localeCompare(b.code));
  const codes: string[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    if (!seen.has(entry.code)) {
      seen.add(entry.code);
      codes.push(entry.code);
    }
  }
  return codes;
}

/** 校验并解析新授权字段 `buttonConfigIds`：配置须存在且非流程按钮配置 */
export async function resolveButtonConfigGrants(rawConfigIds: number[]): Promise<ButtonGrantDescriptor[]> {
  if (rawConfigIds.length === 0) {
    return [];
  }
  const configs = await SysMenuButton.find();
  const configById = new Map(configs.map((config) => [Number(config.id), config]));
  const grants: ButtonGrantDescriptor[] = [];
  for (const id of rawConfigIds) {
    const config = configById.get(id);
    if (!config) {
      throw new ApiError(400, '按钮权限中包含不存在的按钮配置');
    }
    if (config.ownerType === 'flow') {
      throw new ApiError(400, '流程按钮不参与角色按钮授权');
    }
    grants.push({ buttonId: Number(config.buttonId), configId: id });
  }
  return grants;
}

/**
 * 兼容 v1 `buttonIds`（按钮定义 id 集合）：按按钮定义解析为按钮配置授权行。
 * - 定义被现有按钮配置引用：映射到这些配置；
 * - 定义未被引用：按遗留按钮所属菜单/标准动作幂等补齐菜单按钮配置后映射（v1 默认按钮尽量复用内置 `action:<action>` 配置）；
 * - 无所属菜单且未被配置引用的全局目录按钮：保留为遗留授权行（configId=null），权限码沿用定义 code。
 */
async function resolveLegacyButtonDescriptors(
  rawButtonIds: number[],
): Promise<{ rows: ButtonGrantDescriptor[]; byButtonId: Map<number, ButtonGrantDescriptor[]> }> {
  const buttons = await SysButton.find();
  const configs = await SysMenuButton.find();
  const menus = await SysMenu.find();
  const builtinMenuIds = new Set(menus.filter((menu) => menu.isBuiltin).map((menu) => Number(menu.id)));
  const buttonById = new Map(buttons.map((button) => [Number(button.id), button]));
  for (const id of rawButtonIds) {
    if (!buttonById.has(id)) {
      throw new ApiError(400, '按钮权限中包含不存在的按钮');
    }
  }
  const rows: ButtonGrantDescriptor[] = [];
  const byButtonId = new Map<number, ButtonGrantDescriptor[]>();
  const seenConfigIds = new Set<number>();
  const addDescriptor = (buttonId: number, descriptor: ButtonGrantDescriptor): void => {
    const list = byButtonId.get(buttonId) ?? [];
    list.push(descriptor);
    byButtonId.set(buttonId, list);
    if (descriptor.configId !== null) {
      if (seenConfigIds.has(descriptor.configId)) {
        return;
      }
      seenConfigIds.add(descriptor.configId);
    }
    rows.push(descriptor);
  };
  for (const id of rawButtonIds) {
    const def = buttonById.get(id)!;
    // 内置应用的固定按钮配置不参与 v1 buttonIds 的隐式映射（避免一个标准按钮定义授权到全部内置应用）
    const existing = configs.filter(
      (config) =>
        config.ownerType !== 'flow' &&
        Number(config.buttonId) === id &&
        !(config.ownerType === 'menu' && builtinMenuIds.has(Number(config.ownerId))),
    );
    if (existing.length > 0) {
      for (const config of existing) {
        addDescriptor(id, { buttonId: Number(config.buttonId), configId: Number(config.id) });
      }
      continue;
    }
    const menuId = def.menuId === null || def.menuId === undefined ? null : Number(def.menuId);
    const action = standardButtonAction(def);
    if (menuId !== null && action !== null) {
      const builtin = buttons.find((button) => button.code === `action:${action}`);
      const targetButtonId = builtin ? Number(builtin.id) : Number(def.id);
      const existingMenuConfig = configs.find(
        (config) =>
          config.ownerType === 'menu' &&
          Number(config.ownerId) === menuId &&
          Number(config.buttonId) === targetButtonId,
      );
      if (existingMenuConfig) {
        addDescriptor(id, { buttonId: Number(existingMenuConfig.buttonId), configId: Number(existingMenuConfig.id) });
        continue;
      }
      const created = await SysMenuButton.create({
        ownerType: 'menu',
        ownerId: menuId,
        buttonId: targetButtonId,
        label: null,
        icon: null,
        position: null,
        visible: true,
        sort: Number(def.sort ?? 0),
      });
      configs.push(created);
      addDescriptor(id, { buttonId: Number(created.buttonId), configId: Number(created.id) });
      continue;
    }
    if (menuId !== null) {
      const created = await SysMenuButton.create({
        ownerType: 'menu',
        ownerId: menuId,
        buttonId: Number(def.id),
        label: null,
        icon: null,
        position: null,
        visible: true,
        sort: Number(def.sort ?? 0),
      });
      configs.push(created);
      addDescriptor(id, { buttonId: Number(created.buttonId), configId: Number(created.id) });
      continue;
    }
    addDescriptor(id, { buttonId: id, configId: null });
  }
  return { rows, byButtonId };
}

/** 兼容 v1：解析按钮定义 id 集合为按钮配置授权行（未映射的保留为遗留行） */
export async function resolveLegacyButtonGrants(rawButtonIds: number[]): Promise<ButtonGrantDescriptor[]> {
  if (rawButtonIds.length === 0) {
    return [];
  }
  const { rows } = await resolveLegacyButtonDescriptors(rawButtonIds);
  return rows;
}

/**
 * 启动幂等迁移既有角色-按钮授权：把 configId 为空的旧 `sys_role_button` 行映射到按钮配置授权行
 * （标准 v1 默认按钮映射到菜单的内置动作配置；v1 自定义按钮映射/补齐其菜单按钮配置）；
 * 目标按钮定义不存在时清理孤立行；无法映射的全局目录按钮授权保留旧行（read 兼容）。返回迁移行数。
 */
export async function migrateLegacyRoleButtonGrants(): Promise<number> {
  const links = await SysRoleButton.find();
  const pending = links.filter((link) => link.configId === null || link.configId === undefined);
  if (pending.length === 0) {
    return 0;
  }
  const distinctIds = [...new Set(pending.map((link) => Number(link.buttonId)))].sort((a, b) => a - b);
  const buttons = await SysButton.find();
  const existingButtonIds = new Set(buttons.map((button) => Number(button.id)));
  const resolvableIds = distinctIds.filter((id) => existingButtonIds.has(id));
  const { byButtonId } = await resolveLegacyButtonDescriptors(resolvableIds);
  const existingKeys = new Set(
    links
      .filter((link) => link.configId !== null && link.configId !== undefined)
      .map((link) => `${Number(link.roleId)}:${Number(link.configId)}`),
  );
  let migrated = 0;
  for (const link of pending) {
    const roleId = Number(link.roleId);
    const buttonId = Number(link.buttonId);
    if (!existingButtonIds.has(buttonId)) {
      await link.remove(true);
      migrated += 1;
      continue;
    }
    const descriptors = (byButtonId.get(buttonId) ?? []).filter((descriptor) => descriptor.configId !== null);
    if (descriptors.length === 0) {
      continue;
    }
    let assigned = false;
    for (const descriptor of descriptors) {
      const configId = descriptor.configId as number;
      const key = `${roleId}:${configId}`;
      if (existingKeys.has(key)) {
        continue;
      }
      existingKeys.add(key);
      if (!assigned) {
        await SysRoleButton.update({ id: link.id }, { buttonId: descriptor.buttonId, configId });
        assigned = true;
      } else {
        await SysRoleButton.create({ roleId, buttonId: descriptor.buttonId, configId });
      }
      migrated += 1;
    }
    if (!assigned) {
      // 该旧行指向的配置已由同角色其他行授权：清理重复旧行
      await link.remove(true);
    }
  }
  return migrated;
}
