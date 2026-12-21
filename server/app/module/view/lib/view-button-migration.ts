import { inlineCustomButtonCode, isInlineCustomButtonCode } from '../../../lib/button_codes.ts';
import { readJsonArray } from '../../../lib/json.ts';
import { wrapLegacyScriptAsClickEvent } from '../../../lib/script.ts';
import { SysButton } from '../../button/model/SysButton.ts';
import { SysMenuButton } from '../../button/model/SysMenuButton.ts';
import { SysMenu } from '../../menu/model/SysMenu.ts';
import { SysRoleButton } from '../../role/model/SysRoleButton.ts';
import { ViewDef } from '../model/ViewDef.ts';
import {
  DEFAULT_VIEW_BUTTON_ACTIONS,
  isViewStandardAction,
  uniqueCustomButtonKey,
  type ViewButtonConfig,
  type ViewButtonPosition,
} from './view-schema.ts';

export interface ViewButtonMigrationResult {
  migratedViews: number;
  migratedButtons: number;
  migratedGrants: number;
}

interface LegacyCustomConversion {
  oldButtonId: number;
  viewId: number;
  config: ViewButtonConfig;
  shadowButtonId: number;
  configId: number;
}

function positionOf(raw: unknown, fallback: ViewButtonPosition): ViewButtonPosition {
  return raw === 'row' || raw === 'toolbar' ? raw : fallback;
}

function rawButtonIdOf(raw: unknown): number {
  if (typeof raw === 'number' && Number.isSafeInteger(raw) && raw > 0) {
    return raw;
  }
  if (typeof raw === 'string' && /^\d+$/.test(raw.trim())) {
    const id = Number(raw.trim());
    return Number.isSafeInteger(id) && id > 0 ? id : 0;
  }
  return 0;
}

/** 视图默认标准按钮配置（新增/编辑/删除/查看；视图未显式配置 buttons 时迁移补全用） */
function defaultStandardConfigs(buttons: SysButton[]): ViewButtonConfig[] {
  const byAction = new Map<string, SysButton>();
  for (const button of buttons) {
    if (button.type === 'standard' && button.code.startsWith('action:')) {
      const action = button.code.slice('action:'.length);
      if (!byAction.has(action)) {
        byAction.set(action, button);
      }
    }
  }
  const configs: ViewButtonConfig[] = [];
  let sort = 10;
  for (const action of DEFAULT_VIEW_BUTTON_ACTIONS) {
    const def = byAction.get(action);
    if (!def) {
      continue;
    }
    configs.push({
      action,
      buttonId: Number(def.id),
      label: '',
      icon: '',
      position: positionOf(def.position, action === 'add' ? 'toolbar' : 'row'),
      visible: true,
      sort,
      templateUrl: '',
    });
    sort += 10;
  }
  return configs;
}

/**
 * 启动幂等迁移（票 #61）：旧挂在视图上的自定义按钮 → 视图内联自定义按钮。
 * - 来源：视图已保存 buttons 中的旧按钮目录自定义按钮引用、视图级旧按钮配置（ownerType=view）、
 *   指向该视图的视图菜单上的旧按钮配置（ownerType=menu）；
 * - 迁移：生成视图内唯一按钮键（由旧按钮 code 规范化），原按钮 script 包装为 click 事件
 *   `function onClick($inject){...}`（保留 api/ctx 与 await 语义），写入 view_def.buttons；
 * - 授权：生成内部按钮定义行（`custom:view:<viewId>:<key>`，不出现在旧按钮目录）与视图级授权配置行，
 *   把旧配置行授权与 v1 遗留按钮授权迁移到新配置行，清理已迁移的旧配置行与授权；
 *   旧按钮若仍被其它遗留配置引用（如表单旧配置）则保留其遗留授权行；
 * - 重复启动幂等（已迁移的视图不再包含旧自定义按钮引用与旧配置行）。
 */
export async function migrateLegacyViewButtons(): Promise<ViewButtonMigrationResult> {
  const result: ViewButtonMigrationResult = { migratedViews: 0, migratedButtons: 0, migratedGrants: 0 };
  const views = (await ViewDef.find()).filter((view) => !view.isDeleted);
  const buttons = await SysButton.find();
  const configs = await SysMenuButton.find();
  const menus = await SysMenu.find();
  const roleLinks = await SysRoleButton.find();

  const buttonById = new Map(buttons.map((button) => [Number(button.id), button]));
  const shadowByCode = new Map<string, SysButton>();
  for (const button of buttons) {
    if (isInlineCustomButtonCode(button.code)) {
      shadowByCode.set(button.code, button);
    }
  }
  const legacyCustomIds = new Set<number>();
  for (const button of buttons) {
    if (button.type === 'custom' && !isInlineCustomButtonCode(button.code)) {
      legacyCustomIds.add(Number(button.id));
    }
  }
  if (legacyCustomIds.size === 0) {
    return result;
  }

  const viewMenusByView = new Map<number, SysMenu[]>();
  for (const menu of menus) {
    if (menu.contentType !== 'view' || menu.target === null || menu.target === undefined) {
      continue;
    }
    const target = Number(menu.target);
    const list = viewMenusByView.get(target) ?? [];
    list.push(menu);
    viewMenusByView.set(target, list);
  }

  const ensureShadowDef = async (viewId: number, key: string, config: ViewButtonConfig): Promise<number> => {
    const code = inlineCustomButtonCode(viewId, key);
    let shadow = shadowByCode.get(code);
    if (!shadow) {
      shadow = await SysButton.create({
        menuId: null,
        name: config.label || '自定义按钮',
        code,
        isDefault: false,
        icon: config.icon || '',
        category: 'view',
        position: config.position,
        visible: true,
        type: 'custom',
        builtin: false,
        script: null,
        sort: config.sort,
      });
      shadowByCode.set(code, shadow);
      buttons.push(shadow);
    }
    return Number(shadow.id);
  };

  const ensureViewConfigRow = async (viewId: number, shadowId: number, config: ViewButtonConfig): Promise<number> => {
    const existing = configs.find(
      (config_row) =>
        config_row.ownerType === 'view' && Number(config_row.ownerId) === viewId && Number(config_row.buttonId) === shadowId,
    );
    if (existing) {
      return Number(existing.id);
    }
    const created = await SysMenuButton.create({
      ownerType: 'view',
      ownerId: viewId,
      buttonId: shadowId,
      label: config.label || null,
      icon: config.icon || null,
      position: config.position,
      visible: config.visible,
      sort: config.sort,
    });
    configs.push(created);
    return Number(created.id);
  };

  const conversions: LegacyCustomConversion[] = [];
  const retiredConfigIds = new Set<number>();

  for (const view of views) {
    const viewId = Number(view.id);
    const hadExplicitButtons = view.buttons !== null && view.buttons !== undefined;
    const stored = hadExplicitButtons ? readJsonArray<Record<string, unknown>>(view.buttons as unknown) : [];
    const nextButtons: Array<Record<string, unknown> | ViewButtonConfig> = [];
    const usedKeys = new Set<string>();
    for (const entry of stored) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        continue;
      }
      const key = typeof entry.key === 'string' ? entry.key.trim() : '';
      if (key !== '' && !isViewStandardAction(entry.action)) {
        usedKeys.add(key);
      }
    }
    const converted = new Map<number, ViewButtonConfig>();

    const convertLegacy = (
      oldButtonId: number,
      source: { label?: unknown; icon?: unknown; position?: unknown; visible?: unknown; sort?: unknown },
      index: number,
    ): ViewButtonConfig => {
      const def = buttonById.get(oldButtonId);
      const labelText = typeof source.label === 'string' ? source.label.trim() : '';
      const label = (labelText || (def?.name ?? '').trim() || '自定义按钮').slice(0, 64);
      const iconText = typeof source.icon === 'string' ? source.icon.trim() : '';
      const icon = (iconText || (def?.icon ?? '').trim()).slice(0, 64);
      const defPosition = def?.position === 'row' || def?.position === 'toolbar' ? def.position : 'toolbar';
      const position = positionOf(source.position, defPosition);
      const visible = source.visible === undefined || source.visible === null ? true : Boolean(source.visible);
      const sort =
        typeof source.sort === 'number' && Number.isFinite(source.sort)
          ? Math.trunc(source.sort)
          : (index + 1) * 10;
      const key = uniqueCustomButtonKey(def?.code ?? `view_${oldButtonId}`, usedKeys);
      usedKeys.add(key);
      const script = def?.script ?? '';
      const events: Record<string, string> =
        script.trim() !== '' ? { click: wrapLegacyScriptAsClickEvent(script) } : {};
      return { action: null, buttonId: 0, key, label, icon, position, visible, sort, templateUrl: '', events };
    };

    let changed = false;
    for (const [index, entry] of stored.entries()) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        nextButtons.push(entry as Record<string, unknown>);
        continue;
      }
      const oldButtonId = rawButtonIdOf(entry.buttonId);
      const key = typeof entry.key === 'string' ? entry.key.trim() : '';
      if (!isViewStandardAction(entry.action) && key === '' && oldButtonId > 0 && legacyCustomIds.has(oldButtonId)) {
        const config = convertLegacy(oldButtonId, entry, index);
        converted.set(oldButtonId, config);
        nextButtons.push(config);
        result.migratedButtons += 1;
        changed = true;
        continue;
      }
      nextButtons.push(entry);
    }

    const candidateRows: SysMenuButton[] = [];
    for (const row of configs) {
      if (row.ownerType === 'view' && Number(row.ownerId) === viewId && legacyCustomIds.has(Number(row.buttonId))) {
        candidateRows.push(row);
      }
    }
    for (const menu of viewMenusByView.get(viewId) ?? []) {
      for (const row of configs) {
        if (
          row.ownerType === 'menu' &&
          Number(row.ownerId) === Number(menu.id) &&
          legacyCustomIds.has(Number(row.buttonId))
        ) {
          candidateRows.push(row);
        }
      }
    }
    candidateRows.sort((a, b) => Number(a.sort) - Number(b.sort) || Number(a.id) - Number(b.id));
    for (const row of candidateRows) {
      retiredConfigIds.add(Number(row.id));
      const oldButtonId = Number(row.buttonId);
      if (converted.has(oldButtonId)) {
        continue;
      }
      const config = convertLegacy(
        oldButtonId,
        { label: row.label, icon: row.icon, position: row.position, visible: row.visible, sort: row.sort },
        nextButtons.length,
      );
      converted.set(oldButtonId, config);
      nextButtons.push(config);
      result.migratedButtons += 1;
      changed = true;
    }

    if (!changed || converted.size === 0) {
      continue;
    }
    if (!hadExplicitButtons) {
      nextButtons.unshift(...defaultStandardConfigs(buttons));
    }
    await ViewDef.update({ id: view.id }, { buttons: nextButtons });
    result.migratedViews += 1;
    for (const [oldButtonId, config] of converted) {
      const shadowButtonId = await ensureShadowDef(viewId, config.key as string, config);
      const configId = await ensureViewConfigRow(viewId, shadowButtonId, config);
      conversions.push({ oldButtonId, viewId, config, shadowButtonId, configId });
    }
  }

  if (conversions.length === 0 && retiredConfigIds.size === 0) {
    return result;
  }

  const grantedKeys = new Set<string>();
  for (const link of roleLinks) {
    if (link.configId !== null && link.configId !== undefined) {
      grantedKeys.add(`${Number(link.roleId)}:${Number(link.configId)}`);
    }
  }
  const legacyLinkIdsToRemove = new Set<number>();
  for (const conversion of conversions) {
    const retiredForOldButton = new Set<number>();
    for (const configId of retiredConfigIds) {
      const row = configs.find((item) => Number(item.id) === configId);
      if (row && Number(row.buttonId) === conversion.oldButtonId) {
        retiredForOldButton.add(configId);
      }
    }
    const roleIds = new Set<number>();
    for (const link of roleLinks) {
      const roleId = Number(link.roleId);
      if (link.configId !== null && link.configId !== undefined) {
        if (retiredForOldButton.has(Number(link.configId))) {
          roleIds.add(roleId);
        }
      } else if (Number(link.buttonId) === conversion.oldButtonId) {
        roleIds.add(roleId);
        legacyLinkIdsToRemove.add(Number(link.id));
      }
    }
    for (const roleId of roleIds) {
      const grantKey = `${roleId}:${conversion.configId}`;
      if (grantedKeys.has(grantKey)) {
        continue;
      }
      grantedKeys.add(grantKey);
      const created = await SysRoleButton.create({
        roleId,
        buttonId: conversion.shadowButtonId,
        configId: conversion.configId,
      });
      roleLinks.push(created);
      result.migratedGrants += 1;
    }
  }

  for (const configId of retiredConfigIds) {
    await SysRoleButton.remove({ configId }, true);
    await SysMenuButton.remove({ id: configId }, true);
    const index = configs.findIndex((item) => Number(item.id) === configId);
    if (index >= 0) {
      configs.splice(index, 1);
    }
  }
  for (const linkId of legacyLinkIdsToRemove) {
    const link = roleLinks.find((item) => Number(item.id) === linkId);
    if (!link) {
      continue;
    }
    const oldButtonId = Number(link.buttonId);
    const stillReferenced = configs.some(
      (row) => row.ownerType !== 'flow' && Number(row.buttonId) === oldButtonId,
    );
    if (!stillReferenced) {
      await SysRoleButton.remove({ id: link.id }, true);
    }
  }
  return result;
}
