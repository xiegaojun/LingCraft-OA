import { isInlineCustomButtonCode } from '../../../lib/button_codes.ts';
import { FlowDef } from '../../flow/model/FlowDef.ts';
import { FlowInstance } from '../../flow/model/FlowInstance.ts';
import { FormDef } from '../../form/model/FormDef.ts';
import { SysRoleButton } from '../../role/model/SysRoleButton.ts';
import { ViewDef } from '../../view/model/ViewDef.ts';
import { SysButton } from '../model/SysButton.ts';
import { SysMenuButton } from '../model/SysMenuButton.ts';

export interface LegacyButtonCleanupResult {
  removed: number;
}

/** 从 JSON 结构/文本中收集仍被引用的旧按钮定义 id（`buttonId` 字段：视图/表单按钮配置、表单 rule/layout、流程 v2 定义连线按钮） */
function collectButtonRefs(value: unknown, candidates: ReadonlySet<number>, found: Set<number>): void {
  if (value === null || value === undefined) {
    return;
  }
  let text: string;
  try {
    text = typeof value === 'string' ? value : JSON.stringify(value);
  } catch {
    return;
  }
  if (!text.includes('buttonId')) {
    return;
  }
  const pattern = /"buttonId"\s*:\s*(\d+)/g;
  let matched = pattern.exec(text);
  while (matched !== null) {
    const id = Number(matched[1]);
    if (candidates.has(id)) {
      found.add(id);
    }
    matched = pattern.exec(text);
  }
}

/**
 * 启动幂等清理（票 #66）：删除已迁移完成的旧自定义按钮定义（v2 按钮管理遗留数据）。
 *
 * 视图/表单启动迁移（#61/#62）会把引用的旧自定义按钮转换为内联自定义按钮（内部定义码
 * `custom:view:<viewId>:<key>` / `custom:form:<formId>:<key>`），并迁移授权、退役旧配置行；
 * 迁移后不再被任何活动数据引用的旧自定义按钮定义（`type='custom'` 且非内联内部定义、非内置）即为残留数据。
 *
 * 保守保留仍被引用的旧自定义按钮（避免破坏历史数据/授权）：
 * - 被任意按钮配置（sys_menu_button，含流程按钮配置与菜单级旧配置）引用；
 * - 被任意角色按钮授权行（sys_role_button，含未映射的 v1 遗留授权）引用；
 * - 被视图/表单定义 JSON 引用（旧配置尚未迁移或软删记录）；
 * - 被流程 v2 定义或在途实例快照引用（`edges[].button.buttonId`，旧流程详情仍按按钮定义解析名称/图标）。
 *
 * 仅删除完全无引用的旧自定义按钮定义行（以及按定义 id 残留的孤儿授权行）；重复启动幂等。
 */
export async function cleanupLegacyCustomButtons(): Promise<LegacyButtonCleanupResult> {
  const buttons = await SysButton.find();
  const legacyButtons = buttons.filter(
    (button) => button.type === 'custom' && !button.builtin && !isInlineCustomButtonCode(button.code),
  );
  if (legacyButtons.length === 0) {
    return { removed: 0 };
  }
  const legacyIds = new Set(legacyButtons.map((button) => Number(button.id)));
  const referenced = new Set<number>();

  const configs = await SysMenuButton.find();
  for (const config of configs) {
    const buttonId = Number(config.buttonId);
    if (legacyIds.has(buttonId)) {
      referenced.add(buttonId);
    }
  }
  const roleLinks = await SysRoleButton.find();
  for (const link of roleLinks) {
    const buttonId = Number(link.buttonId);
    if (legacyIds.has(buttonId)) {
      referenced.add(buttonId);
    }
  }
  for (const view of await ViewDef.find().unparanoid) {
    collectButtonRefs(view.buttons, legacyIds, referenced);
  }
  for (const form of await FormDef.find().unparanoid) {
    collectButtonRefs(form.buttons, legacyIds, referenced);
    collectButtonRefs(form.rule, legacyIds, referenced);
    collectButtonRefs(form.layout, legacyIds, referenced);
  }
  for (const flowDef of await FlowDef.find().unparanoid) {
    collectButtonRefs(flowDef.definition, legacyIds, referenced);
  }
  for (const instance of await FlowInstance.find()) {
    collectButtonRefs(instance.definition, legacyIds, referenced);
  }

  let removed = 0;
  for (const button of legacyButtons) {
    const buttonId = Number(button.id);
    if (referenced.has(buttonId)) {
      continue;
    }
    await SysRoleButton.remove({ buttonId }, true);
    await SysButton.remove({ id: buttonId }, true);
    removed += 1;
  }
  return { removed };
}
