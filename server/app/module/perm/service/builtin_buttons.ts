import { SysButton } from '../../button/model/SysButton.ts';
import { SysMenuButton } from '../../button/model/SysMenuButton.ts';
import { SysMenu } from '../../menu/model/SysMenu.ts';
import { SysRoleButton } from '../../role/model/SysRoleButton.ts';
import { SysRoleMenu } from '../../role/model/SysRoleMenu.ts';
import { BUILTIN_APP_BUTTONS } from '../lib/fixed_buttons.ts';

export interface BuiltinAppButtonSyncResult {
  /** 本次新建的固定按钮配置数 */
  createdConfigs: number;
  /** 本次被纠正回固定定义的配置数（本地改名校验） */
  normalizedConfigs: number;
  /** 本次清理的非固定配置数（内置应用固定按钮不可增删改） */
  removedConfigs: number;
  /** 升级迁移授予的按钮授权行数 */
  grantedGrants: number;
}

/**
 * 启动幂等同步内置应用固定按钮配置（ADR-0011 / Issue #47）：
 * - 各内置应用按代码目录补齐菜单按钮配置（ownerType=menu），已有的固定配置强制回归固定定义（不可增删改），
 *   并清理该菜单上多出的非固定配置及其角色授权（内置应用不支持重新配置菜单按钮）；
 * - 回收站等尚未创建菜单的应用跳过（#55 创建菜单后下次启动自动同步）。
 */
export async function syncBuiltinAppButtonConfigs(): Promise<BuiltinAppButtonSyncResult> {
  const result: BuiltinAppButtonSyncResult = {
    createdConfigs: 0,
    normalizedConfigs: 0,
    removedConfigs: 0,
    grantedGrants: 0,
  };
  const menus = await SysMenu.find();
  const menuByCode = new Map(
    menus.filter((menu) => menu.code).map((menu) => [menu.code as string, menu] as const),
  );
  const buttons = await SysButton.find();
  // 固定按钮定义：标准按钮 `action:<动作键>`，内置应用独有按钮 `app:<动作键>`（同动作键优先标准按钮）
  const defByAction = new Map<string, SysButton>();
  for (const button of buttons) {
    if (button.type !== 'standard') {
      continue;
    }
    const matched = /^(?:action|app):([A-Za-z0-9_-]+)$/.exec(button.code);
    if (matched && !defByAction.has(matched[1])) {
      defByAction.set(matched[1], button);
    }
  }
  const allConfigs = await SysMenuButton.find();
  const roleMenuLinks = await SysRoleMenu.find();
  const roleButtonLinks = await SysRoleButton.find();
  const existingGrantKeys = new Set(
    roleButtonLinks
      .filter((link) => link.configId !== null && link.configId !== undefined)
      .map((link) => `${Number(link.roleId)}:${Number(link.configId)}`),
  );
  for (const app of BUILTIN_APP_BUTTONS) {
    const menu = menuByCode.get(app.menuCode);
    if (!menu) {
      continue;
    }
    const menuId = Number(menu.id);
    const menuConfigs = allConfigs.filter(
      (config) => config.ownerType === 'menu' && Number(config.ownerId) === menuId,
    );
    const fixedButtonIds = new Set<number>();
    let createdAny = false;
    for (const [index, fixed] of app.buttons.entries()) {
      const def = defByAction.get(fixed.action);
      if (!def) {
        continue;
      }
      const buttonId = Number(def.id);
      fixedButtonIds.add(buttonId);
      const sort = (index + 1) * 10;
      const existing = menuConfigs.find((config) => Number(config.buttonId) === buttonId);
      if (existing) {
        const dirty =
          (existing.label ?? null) !== null ||
          (existing.icon ?? null) !== null ||
          (existing.position ?? null) !== null ||
          !existing.visible ||
          Number(existing.sort) !== sort;
        if (dirty) {
          await SysMenuButton.update(
            { id: existing.id },
            { label: null, icon: null, position: null, visible: true, sort },
          );
          result.normalizedConfigs += 1;
        }
        continue;
      }
      const created = await SysMenuButton.create({
        ownerType: 'menu',
        ownerId: menuId,
        buttonId,
        label: null,
        icon: null,
        position: null,
        visible: true,
        sort,
      });
      menuConfigs.push(created);
      allConfigs.push(created);
      createdAny = true;
      result.createdConfigs += 1;
    }
    // 清理该内置应用菜单上多出的配置（不可增删改）：连带清理角色对这些配置的授权
    const extras = menuConfigs.filter((config) => !fixedButtonIds.has(Number(config.buttonId)));
    for (const extra of extras) {
      await SysRoleButton.remove({ configId: Number(extra.id) }, true);
      await SysMenuButton.remove({ id: extra.id }, true);
      const index = allConfigs.findIndex((config) => Number(config.id) === Number(extra.id));
      if (index >= 0) {
        allConfigs.splice(index, 1);
      }
      result.removedConfigs += 1;
    }
    // 升级迁移：固定按钮配置首次同步生成时，已拥有该应用菜单权限的角色自动获得该应用全部固定按钮
    if (createdAny) {
      const fixedConfigs = menuConfigs.filter((config) => fixedButtonIds.has(Number(config.buttonId)));
      const roleIds = [
        ...new Set(
          roleMenuLinks.filter((link) => Number(link.menuId) === menuId).map((link) => Number(link.roleId)),
        ),
      ].sort((a, b) => a - b);
      for (const roleId of roleIds) {
        for (const config of fixedConfigs) {
          const configId = Number(config.id);
          const key = `${roleId}:${configId}`;
          if (existingGrantKeys.has(key)) {
            continue;
          }
          existingGrantKeys.add(key);
          await SysRoleButton.create({ roleId, buttonId: Number(config.buttonId), configId });
          result.grantedGrants += 1;
        }
      }
    }
  }
  return result;
}
