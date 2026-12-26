import { isInlineCustomButtonCode } from '../../../lib/button_codes.ts';
import { readJsonArray } from '../../../lib/json.ts';
import { wrapLegacyScriptAsClickEvent } from '../../../lib/script.ts';
import { isPlainObject } from '../../../lib/validation.ts';
import { SysButton } from '../../button/model/SysButton.ts';
import { SysMenuButton } from '../../button/model/SysMenuButton.ts';
import { SysRoleButton } from '../../role/model/SysRoleButton.ts';
import { SysMenu } from '../../menu/model/SysMenu.ts';
import { FormDef } from '../model/FormDef.ts';
import { ensureFormInlineButtonDef, nextInlineButtonKey, walkRuleTree } from './form-buttons.ts';
import { FNX_PREFIX, assertFnXScript } from './rule_common.ts';
import { deriveSchemaFromRule } from './rule_derive.ts';
import type { FormRuleBundle } from './rule.ts';
import type { FormButtonConfig, FormLayoutNode } from './schema.ts';
import { type FormButtonPosition } from './schema.ts';

export interface FormButtonMigrationResult {
  migratedForms: number;
  migratedButtons: number;
  migratedGrants: number;
}

interface LegacyConversion {
  formId: number;
  oldButtonId: number;
  key: string;
  label: string;
  icon: string;
  position: string;
  sort: number;
  shadowButtonId: number;
  configId: number;
}

function positionOf(raw: unknown, fallback: FormButtonPosition): FormButtonPosition {
  return raw === 'formInline' || raw === 'formFooter' ? raw : fallback;
}

/**
 * 启动幂等迁移（票 #62）：旧表单自定义按钮 → 表单内联自定义按钮（或标准动作按钮）。
 * - 来源：表单已保存 buttons 中旧按钮目录自定义按钮引用、rule 中 lcButton 引用自定义按钮目录定义、
 *   旧布局读模型 button 节点引用（无 rule 的旧表单）；同时把标准按钮目录引用归一为内置标准动作键；
 * - 迁移：生成表单内唯一按钮键，原按钮 script 包装为 click 事件函数 `function onClick($inject){...}`
 *   （保留 api/ctx 与 await 语义）写入 events.click / rule `on.click`；rule 存在时按 rule 重新派生布局读模型；
 * - 授权：生成内部按钮定义行（`custom:form:<formId>:<key>`，不出现在旧按钮目录）与表单级授权配置行
 *   （ownerType=form），把旧表单/表单菜单旧按钮配置授权与 v1 遗留按钮授权迁移到新配置行，
 *   清理已迁移的旧配置行与授权；旧按钮若仍被其它配置引用则保留其遗留授权行；
 * - 重复启动幂等（已迁移的表单不再包含旧自定义按钮引用）。
 */
export async function migrateLegacyFormButtons(): Promise<FormButtonMigrationResult> {
  const result: FormButtonMigrationResult = { migratedForms: 0, migratedButtons: 0, migratedGrants: 0 };
  const forms = (await FormDef.find()).filter((form) => !form.isDeleted);
  const buttons = await SysButton.find();
  const configs = await SysMenuButton.find();
  const menus = await SysMenu.find();
  const roleLinks = await SysRoleButton.find();

  const buttonById = new Map(buttons.map((button) => [Number(button.id), button]));
  const legacyCustomIds = new Set<number>();
  for (const button of buttons) {
    if (button.type === 'custom' && !isInlineCustomButtonCode(button.code)) {
      legacyCustomIds.add(Number(button.id));
    }
  }
  if (legacyCustomIds.size === 0) {
    return result;
  }
  const allButtonIds = new Set(buttons.map((button) => Number(button.id)));

  const formMenusByForm = new Map<number, SysMenu[]>();
  for (const menu of menus) {
    if (menu.contentType !== 'form' || menu.target === null || menu.target === undefined) {
      continue;
    }
    const target = Number(menu.target);
    const list = formMenusByForm.get(target) ?? [];
    list.push(menu);
    formMenusByForm.set(target, list);
  }

  const ensureFormConfigRow = async (
    formId: number,
    shadowId: number,
    entry: { label: string; icon: string; position: string; sort: number },
  ): Promise<number> => {
    const existing = configs.find(
      (row) => row.ownerType === 'form' && Number(row.ownerId) === formId && Number(row.buttonId) === shadowId,
    );
    if (existing) {
      return Number(existing.id);
    }
    const created = await SysMenuButton.create({
      ownerType: 'form',
      ownerId: formId,
      buttonId: shadowId,
      label: entry.label || null,
      icon: entry.icon || null,
      position: entry.position,
      visible: true,
      sort: entry.sort,
    });
    configs.push(created);
    return Number(created.id);
  };

  const conversions: LegacyConversion[] = [];
  const retiredConfigIds = new Set<number>();

  for (const form of forms) {
    const formId = Number(form.id);
    const hadButtons = form.buttons !== null && form.buttons !== undefined;
    const storedButtons = hadButtons ? readJsonArray<Record<string, unknown>>(form.buttons as unknown) : [];
    const rawRule = form.rule as unknown;
    const hasRule = isPlainObject(rawRule) && Array.isArray((rawRule as Record<string, unknown>).rule);
    const rule = hasRule ? ((rawRule as Record<string, unknown>).rule as Record<string, unknown>[]) : null;
    const storedLayout = readJsonArray<Record<string, unknown>>(form.layout as unknown);

    const usedKeys = new Set<string>();
    const collectExistingKeys = (list: unknown[], keyField: 'key' | 'props'): void => {
      for (const item of list) {
        if (!isPlainObject(item)) {
          continue;
        }
        const record = item as Record<string, unknown>;
        const key =
          keyField === 'key'
            ? record.key
            : isPlainObject(record.props)
              ? (record.props as Record<string, unknown>).key
              : undefined;
        if (typeof key === 'string' && key.trim() !== '') {
          usedKeys.add(key.trim());
        }
      }
    };
    collectExistingKeys(storedButtons, 'key');
    if (rule) {
      walkRuleTree(rule, (node) => {
        if (node.type === 'lcButton' && isPlainObject(node.props)) {
          const key = (node.props as Record<string, unknown>).key;
          if (typeof key === 'string' && key.trim() !== '') {
            usedKeys.add(key.trim());
          }
        }
      });
    }

    const pendingConversions: LegacyConversion[] = [];
    let changed = false;
    let buttonsChanged = false;
    let ruleChanged = false;
    let layoutChanged = false;

    const convertLegacyDef = (
      oldButtonId: number,
      source: { label?: unknown; icon?: unknown; position?: unknown; sort?: unknown },
      defaultPosition: FormButtonPosition,
    ): { key: string; label: string; icon: string; position: string; sort: number; buttonStyle: string } | null => {
      const def = buttonById.get(oldButtonId);
      if (!def || def.type !== 'custom' || isInlineCustomButtonCode(def.code)) {
        return null;
      }
      const labelText = typeof source.label === 'string' ? source.label.trim() : '';
      const label = (labelText || (def.name ?? '').trim() || '自定义按钮').slice(0, 64);
      const iconText = typeof source.icon === 'string' ? source.icon.trim() : '';
      // 表单按钮 icon 为空 = 真无图标（不回退按钮定义图标）：迁移只保留表单显式配置的图标
      const icon = iconText.slice(0, 64);
      const position = positionOf(source.position, positionOf(def.position, defaultPosition));
      const sort = typeof source.sort === 'number' && Number.isFinite(source.sort) ? Math.trunc(source.sort) : 0;
      const key = nextInlineButtonKey(def.code || `form_${oldButtonId}`, usedKeys);
      return { key, label, icon, position, sort, buttonStyle: 'default' };
    };

    const nextButtons: Array<Record<string, unknown>> = [];
    if (hadButtons) {
      for (const entry of storedButtons) {
        if (!isPlainObject(entry)) {
          nextButtons.push(entry as Record<string, unknown>);
          continue;
        }
        const oldButtonId =
          typeof entry.buttonId === 'number' && Number.isSafeInteger(entry.buttonId) && entry.buttonId > 0
            ? entry.buttonId
            : 0;
        if (typeof entry.key === 'string' && entry.key.trim() !== '') {
          nextButtons.push(entry);
          continue;
        }
        if (oldButtonId > 0 && legacyCustomIds.has(oldButtonId)) {
          const converted = convertLegacyDef(oldButtonId, entry, 'formFooter');
          const def = buttonById.get(oldButtonId)!;
          if (converted) {
            const script = (def.script ?? '').trim();
            nextButtons.push({
              action: null,
              buttonId: 0,
              key: converted.key,
              label: converted.label,
              icon: converted.icon,
              visible: entry.visible === undefined || entry.visible === null ? true : Boolean(entry.visible),
              sort: converted.sort,
              position: converted.position,
              buttonStyle: converted.buttonStyle,
              events: script !== '' ? { click: wrapLegacyScriptAsClickEvent(script) } : {},
            });
            pendingConversions.push({
              formId,
              oldButtonId,
              key: converted.key,
              label: converted.label,
              icon: converted.icon,
              position: converted.position,
              sort: converted.sort,
              shadowButtonId: 0,
              configId: 0,
            });
            result.migratedButtons += 1;
            buttonsChanged = true;
            changed = true;
            continue;
          }
        }
        nextButtons.push(entry);
      }
    }

    if (rule) {
      walkRuleTree(rule, (node) => {
        if (node.type !== 'lcButton' || !isPlainObject(node.props)) {
          return;
        }
        const props = node.props as Record<string, unknown>;
        const oldButtonId =
          typeof props.buttonId === 'number' && Number.isSafeInteger(props.buttonId) && props.buttonId > 0
            ? props.buttonId
            : 0;
        if (oldButtonId <= 0) {
          return;
        }
        const def = buttonById.get(oldButtonId);
        if (!def) {
          return;
        }
        if (def.type === 'custom' && legacyCustomIds.has(oldButtonId)) {
          const converted = convertLegacyDef(oldButtonId, props, 'formInline');
          if (!converted) {
            return;
          }
          delete props.buttonId;
          props.key = converted.key;
          props.label = converted.label;
          props.icon = converted.icon;
          const script = (def.script ?? '').trim();
          if (script !== '') {
            const currentOn = isPlainObject(node.on) ? { ...(node.on as Record<string, unknown>) } : {};
            const existingClick = typeof currentOn.click === 'string' ? currentOn.click.trim() : '';
            const existingBody = existingClick.startsWith('$FNX:') ? existingClick.slice('$FNX:'.length) : '';
            const body = [
              'const api = $inject.api;',
              'const ctx = $inject.ctx;',
              'await (async () => {',
              script.replace(/\r\n/g, '\n'),
              '})();',
            ].join('\n');
            currentOn.click = assertFnXScript(
              `${FNX_PREFIX}${existingBody ? `${body}\n${existingBody}` : body}`,
              '按钮组件事件「click」',
            );
            node.on = currentOn;
          }
          pendingConversions.push({
            formId,
            oldButtonId,
            key: converted.key,
            label: converted.label,
            icon: converted.icon,
            position: converted.position,
            sort: converted.sort,
            shadowButtonId: 0,
            configId: 0,
          });
          result.migratedButtons += 1;
          ruleChanged = true;
          changed = true;
          return;
        }
        // 内置标准按钮目录引用保留 buttonId 只读兼容（运行时按内置标准动作解析）
      });
    }

    let nextLayout: Record<string, unknown>[] = storedLayout;
    if (rule && ruleChanged) {
      // rule 已转换：按 rule 重新派生布局读模型（字段未变化，不涉及 DDL）
      const derived = deriveSchemaFromRule(rule, allButtonIds);
      nextLayout = derived.layout as unknown as Record<string, unknown>[];
      layoutChanged = true;
    } else if (!rule && storedLayout.length > 0) {
      nextLayout = storedLayout.map((node) => {
        if (!isPlainObject(node) || node.type !== 'button') {
          return node;
        }
        const oldButtonId =
          typeof node.buttonId === 'number' && Number.isSafeInteger(node.buttonId) && node.buttonId > 0
            ? node.buttonId
            : 0;
        if (oldButtonId <= 0) {
          return node;
        }
        const def = buttonById.get(oldButtonId);
        if (!def) {
          return node;
        }
        if (def.type === 'custom' && legacyCustomIds.has(oldButtonId)) {
          const converted = convertLegacyDef(oldButtonId, node, 'formInline');
          if (!converted) {
            return node;
          }
          const script = (def.script ?? '').trim();
          const existingClick =
            isPlainObject(node.events) && typeof node.events.click === 'string' ? node.events.click : '';
          const click = [script, existingClick].filter((item) => item.trim() !== '').join('\n');
          const migrated: Record<string, unknown> = {
            type: 'button',
            buttonId: 0,
            key: converted.key,
            label: converted.label,
            icon: converted.icon,
            buttonStyle: typeof node.buttonStyle === 'string' ? node.buttonStyle : 'default',
            position: converted.position,
          };
          if (click !== '') {
            migrated.events = { click };
          }
          pendingConversions.push({
            formId,
            oldButtonId,
            key: converted.key,
            label: converted.label,
            icon: converted.icon,
            position: converted.position,
            sort: converted.sort,
            shadowButtonId: 0,
            configId: 0,
          });
          result.migratedButtons += 1;
          layoutChanged = true;
          changed = true;
          return migrated;
        }
        // 内置标准按钮目录引用保留 buttonId 只读兼容
        return node;
      });
    }

    // 旧配置行（表单级或表单菜单级）中引用"本表单已迁移旧自定义按钮"的行：随迁移退役；
    // 未被表单引用的旧自定义按钮（如旧菜单工具栏自定义按钮）保持原样，不清理其配置与授权
    const convertedOldButtonIds = new Set(pendingConversions.map((conversion) => conversion.oldButtonId));
    const scopedMenuIds = new Set((formMenusByForm.get(formId) ?? []).map((menu) => Number(menu.id)));
    for (const row of configs) {
      if (!legacyCustomIds.has(Number(row.buttonId)) || !convertedOldButtonIds.has(Number(row.buttonId))) {
        continue;
      }
      const inFormScope =
        (row.ownerType === 'form' && Number(row.ownerId) === formId) ||
        (row.ownerType === 'menu' && scopedMenuIds.has(Number(row.ownerId)));
      if (inFormScope) {
        retiredConfigIds.add(Number(row.id));
      }
    }

    if (!changed) {
      continue;
    }
    const update: { buttons?: FormButtonConfig[]; rule?: FormRuleBundle; layout?: FormLayoutNode[] } = {};
    if (buttonsChanged) {
      update.buttons = nextButtons as unknown as FormButtonConfig[];
    }
    if (ruleChanged && rule) {
      update.rule = { ...(rawRule as Record<string, unknown>), rule } as unknown as FormRuleBundle;
    }
    if (layoutChanged) {
      update.layout = nextLayout as unknown as FormLayoutNode[];
    }
    await FormDef.update({ id: form.id }, update);
    result.migratedForms += 1;

    for (const conversion of pendingConversions) {
      const shadowButtonId = await ensureFormInlineButtonDef(
        formId,
        {
          key: conversion.key,
          label: conversion.label,
          icon: conversion.icon,
          position: conversion.position,
          sort: conversion.sort,
        },
        buttons,
      );
      const configId = await ensureFormConfigRow(formId, shadowButtonId, conversion);
      conversion.shadowButtonId = shadowButtonId;
      conversion.configId = configId;
      conversions.push(conversion);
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
    const stillReferenced = configs.some((row) => row.ownerType !== 'flow' && Number(row.buttonId) === oldButtonId);
    if (!stillReferenced) {
      await SysRoleButton.remove({ id: link.id }, true);
    }
  }
  return result;
}
