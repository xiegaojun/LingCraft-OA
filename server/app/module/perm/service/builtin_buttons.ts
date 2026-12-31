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

/** 回收站固定按钮拆分前的旧动作键 → 新动作键（ADR-0019：旧授权精确迁移为业务数据两枚） */
const RECYCLE_LEGACY_ACTION_MAP: Record<string, string> = {
  restore: 'restoreBusiness',
  purge: 'purgeBusiness',
};

function standardActionOfCode(code: string): string | null {
  const matched = /^(?:action|app):([A-Za-z0-9_-]+)$/.exec(code);
  return matched ? matched[1] : null;
}

/**
 * 启动幂等同步内置应用固定按钮配置（ADR-0011 / Issue #47 / ADR-0019）：
 * - 各内置应用按代码目录补齐菜单按钮配置（ownerType=menu），已有的固定配置强制回归固定定义（不可增删改），
 *   并清理该菜单上多出的非固定配置及其角色授权（内置应用不支持重新配置菜单按钮）；
 * - 回收站四按钮：旧 restore/purge 的角色授权精确迁移为 restoreBusiness/purgeBusiness，
 *   内置应用两枚不自动授予已有角色（仅显式授权；admin 绕过），旧 `app:restore`/`app:purge` 定义与配置清理；
 * - 其他内置应用保持「首次生成配置时自动授予已有该菜单权限的角色」（升级不缩小权限）；
 * - 回收站等尚未创建菜单的应用跳过（创建菜单后下次启动自动同步）。
 */
export async function syncBuiltinAppButtonConfigs(): Promise<BuiltinAppButtonSyncResult> {
  const result: BuiltinAppButtonSyncResult = {
    createdConfigs: 0,
    normalizedConfigs: 0,
    removedConfigs: 0,
    grantedGrants: 0,
  };
  const menus = await SysMenu.find();
  const menuByCode = new Map(menus.filter((menu) => menu.code).map((menu) => [menu.code as string, menu] as const));
  const buttons = await SysButton.find();
  const buttonById = new Map(buttons.map((button) => [Number(button.id), button]));
  // 固定按钮定义：标准按钮 `action:<动作键>`，内置应用独有按钮 `app:<动作键>`（同动作键优先标准按钮）
  const defByAction = new Map<string, SysButton>();
  for (const button of buttons) {
    if (button.type !== 'standard') {
      continue;
    }
    const matched = standardActionOfCode(button.code);
    if (matched && !defByAction.has(matched)) {
      defByAction.set(matched, button);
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
    const menuConfigs = allConfigs.filter((config) => config.ownerType === 'menu' && Number(config.ownerId) === menuId);
    const fixedButtonIds = new Set<number>();
    const fixedByAction = new Map<string, { config: SysMenuButton; buttonId: number }>();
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
        fixedByAction.set(fixed.action, { config: existing, buttonId });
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
      fixedByAction.set(fixed.action, { config: created, buttonId });
      createdAny = true;
      result.createdConfigs += 1;
    }
    if (app.menuCode === 'recycle-bin') {
      // 旧 restore/purge 授权精确迁移为业务数据两枚（原生配置授权与 v1 遗留授权行都处理）
      for (const [legacyAction, nextAction] of Object.entries(RECYCLE_LEGACY_ACTION_MAP)) {
        const target = fixedByAction.get(nextAction);
        if (!target) {
          continue;
        }
        const targetConfigId = Number(target.config.id);
        const legacyConfigs = menuConfigs.filter((config) => {
          const button = buttonById.get(Number(config.buttonId));
          return button ? standardActionOfCode(button.code) === legacyAction : false;
        });
        const legacyButtonIds = new Set<number>();
        for (const legacyConfig of legacyConfigs) {
          legacyButtonIds.add(Number(legacyConfig.buttonId));
          const legacyConfigId = Number(legacyConfig.id);
          const rows = roleButtonLinks.filter(
            (link) =>
              (link.configId !== null && link.configId !== undefined && Number(link.configId) === legacyConfigId) ||
              (link.configId === null && Number(link.buttonId) === Number(legacyConfig.buttonId)),
          );
          for (const link of rows) {
            const roleId = Number(link.roleId);
            const key = `${roleId}:${targetConfigId}`;
            if (existingGrantKeys.has(key)) {
              await link.remove(true);
              continue;
            }
            existingGrantKeys.add(key);
            await SysRoleButton.update({ id: link.id }, { buttonId: target.buttonId, configId: targetConfigId });
          }
        }
        const legacyDefs = buttons.filter(
          (button) => button.type === 'standard' && button.code === `app:${legacyAction}`,
        );
        for (const legacyDef of legacyDefs) {
          legacyButtonIds.add(Number(legacyDef.id));
        }
        const remainingLegacyRows = roleButtonLinks.filter(
          (link) =>
            (link.configId === null || link.configId === undefined) && legacyButtonIds.has(Number(link.buttonId)),
        );
        for (const link of remainingLegacyRows) {
          const roleId = Number(link.roleId);
          const key = `${roleId}:${targetConfigId}`;
          if (existingGrantKeys.has(key)) {
            await link.remove(true);
            continue;
          }
          existingGrantKeys.add(key);
          await SysRoleButton.update({ id: link.id }, { buttonId: target.buttonId, configId: targetConfigId });
        }
        // 旧 `app:<legacyAction>` 按钮定义不再属于目录：清理定义与其残留授权
        for (const legacyDef of legacyDefs) {
          await SysRoleButton.remove({ buttonId: Number(legacyDef.id) }, true);
          await SysButton.remove({ id: legacyDef.id }, true);
        }
      }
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
    // （回收站按旧授权精确迁移，不自动授予内置应用两枚）
    if (createdAny && app.autoGrantOnCreate !== false) {
      const fixedConfigs = menuConfigs.filter((config) => fixedButtonIds.has(Number(config.buttonId)));
      const roleIds = [
        ...new Set(roleMenuLinks.filter((link) => Number(link.menuId) === menuId).map((link) => Number(link.roleId))),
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
