import { ApiError } from '../../../lib/api_response.ts';
import {
  inlineFormCustomButtonCode,
  parseInlineCustomButtonCode,
  sanitizeCustomButtonKey,
  uniqueCustomButtonKey,
} from '../../../lib/button_codes.ts';
import { isPlainObject } from '../../../lib/validation.ts';
import { SysButton } from '../../button/model/SysButton.ts';
import { SysMenuButton } from '../../button/model/SysMenuButton.ts';
import { standardButtonAction } from '../../perm/service/button_grants.ts';
import { SysRoleButton } from '../../role/model/SysRoleButton.ts';
import { FNX_PREFIX, assertFnXScript } from './rule_common.ts';
import { isFormStandardButtonAction } from './schema.ts';

/** 表单内联自定义按钮（运行与授权同步条目） */
export interface FormInlineButtonEntry {
  key: string;
  label: string;
  icon: string;
  position: string;
  buttonStyle: string;
  visible: boolean;
  sort: number;
}

const BUTTON_POSITIONS = ['formInline', 'formFooter'];

/** 是否为表单内联自定义按钮内部定义码（custom:form:<formId>:<key>） */
export function isFormInlineButtonCode(code: string | null | undefined): boolean {
  return parseInlineCustomButtonCode(code)?.ownerType === 'form';
}

/** 遍历 rule JSON 中的全部节点（children / props.rule / props.columns[].rule） */
export function walkRuleTree(nodes: unknown, visit: (node: Record<string, unknown>) => void): void {
  if (!Array.isArray(nodes)) {
    return;
  }
  for (const raw of nodes) {
    if (!isPlainObject(raw)) {
      continue;
    }
    const node = raw as Record<string, unknown>;
    visit(node);
    if (Array.isArray(node.children)) {
      walkRuleTree(node.children, visit);
    }
    const props = isPlainObject(node.props) ? (node.props as Record<string, unknown>) : null;
    if (props) {
      if (Array.isArray(props.rule)) {
        walkRuleTree(props.rule, visit);
      }
      if (Array.isArray(props.columns)) {
        for (const column of props.columns) {
          if (isPlainObject(column)) {
            walkRuleTree((column as Record<string, unknown>).rule, visit);
          }
        }
      }
    }
  }
}

/**
 * 收集表单内联自定义按钮（表单级 buttons 配置 + rule 中 lcButton 内联节点）：
 * 返回按排序归一的条目；同一按钮键在表单内重复时抛出 400。
 */
export function collectFormInlineButtons(
  buttons: Array<Record<string, unknown>>,
  rule: unknown,
): FormInlineButtonEntry[] {
  const entries: FormInlineButtonEntry[] = [];
  const seen = new Set<string>();
  const add = (entry: FormInlineButtonEntry): void => {
    if (seen.has(entry.key)) {
      throw new ApiError(400, `表单自定义按钮键「${entry.key}」重复`);
    }
    seen.add(entry.key);
    entries.push(entry);
  };
  const configs = buttons
    .filter((item) => typeof item.key === 'string' && item.key.trim() !== '')
    .sort((a, b) => Number(a.sort ?? 0) - Number(b.sort ?? 0));
  for (const config of configs) {
    const position = BUTTON_POSITIONS.includes(String(config.position)) ? String(config.position) : 'formFooter';
    add({
      key: String(config.key).trim(),
      label: String(config.label ?? '').trim() || '自定义按钮',
      icon: String(config.icon ?? '').trim(),
      position,
      buttonStyle: typeof config.buttonStyle === 'string' && config.buttonStyle ? config.buttonStyle : 'default',
      visible: config.visible !== false,
      sort: Number.isFinite(Number(config.sort)) ? Number(config.sort) : 0,
    });
  }
  let ruleOrder = 0;
  walkRuleTree(rule, (node) => {
    if (node.type !== 'lcButton') {
      return;
    }
    const props = isPlainObject(node.props) ? (node.props as Record<string, unknown>) : {};
    if (typeof props.key !== 'string' || props.key.trim() === '') {
      return;
    }
    const position = BUTTON_POSITIONS.includes(String(props.position)) ? String(props.position) : 'formInline';
    ruleOrder += 1;
    add({
      key: props.key.trim(),
      label: String(props.label ?? '').trim() || '自定义按钮',
      icon: String(props.icon ?? '').trim(),
      position,
      buttonStyle: typeof props.buttonStyle === 'string' && props.buttonStyle ? props.buttonStyle : 'default',
      visible: true,
      sort: 1000 + ruleOrder * 10,
    });
  });
  return entries.map((entry, index) => ({ ...entry, sort: (index + 1) * 10 }));
}

/** 确保表单内联自定义按钮的内部按钮定义行存在（code custom:form:<formId>:<key>，不出现在旧按钮目录） */
export async function ensureFormInlineButtonDef(
  formId: number,
  entry: Pick<FormInlineButtonEntry, 'key' | 'label' | 'icon' | 'position' | 'sort'>,
  buttons: SysButton[],
): Promise<number> {
  const code = inlineFormCustomButtonCode(formId, entry.key);
  const name = entry.label || '自定义按钮';
  const icon = entry.icon || '';
  const position = BUTTON_POSITIONS.includes(entry.position) ? entry.position : 'formFooter';
  const existing = buttons.find((button) => button.code === code);
  if (!existing) {
    const created = await SysButton.create({
      menuId: null,
      name,
      code,
      isDefault: false,
      icon,
      category: 'form',
      position,
      visible: true,
      type: 'custom',
      builtin: false,
      script: null,
      sort: entry.sort,
    });
    buttons.push(created);
    return Number(created.id);
  }
  const dirty =
    existing.name !== name ||
    (existing.icon ?? '') !== icon ||
    existing.position !== position ||
    Number(existing.sort) !== entry.sort;
  if (dirty) {
    await SysButton.update({ id: existing.id }, { name, icon, position, sort: entry.sort });
  }
  return Number(existing.id);
}

/**
 * 同步表单内联自定义按钮的授权配置行（ownerType=form，供角色权限树聚合与权限码计算）：
 * - 按按钮键幂等 upsert 内部按钮定义行与配置行（保留既有配置行 id 以维持角色授权）；
 * - 移除不再存在的内联自定义按钮配置行并清理其角色授权（仅管理 custom:form: 内部定义对应行，不触碰旧数据）；
 */
export async function syncFormInlineButtonConfigs(formId: number, entries: FormInlineButtonEntry[]): Promise<void> {
  const buttons = await SysButton.find();
  const existing = await SysMenuButton.find({ ownerType: 'form', ownerId: formId });
  const buttonById = new Map(buttons.map((button) => [Number(button.id), button]));
  const managed = existing.filter((row) => {
    const button = buttonById.get(Number(row.buttonId));
    return button !== undefined && isFormInlineButtonCode(button.code);
  });

  const desired = new Map<
    number,
    { buttonId: number; label: string | null; icon: string | null; position: string; visible: boolean; sort: number }
  >();
  const sorted = [...entries].sort((a, b) => a.sort - b.sort);
  for (const entry of sorted) {
    const shadowId = await ensureFormInlineButtonDef(formId, entry, buttons);
    desired.set(shadowId, {
      buttonId: shadowId,
      label: entry.label || null,
      icon: entry.icon || null,
      position: BUTTON_POSITIONS.includes(entry.position) ? entry.position : 'formFooter',
      visible: entry.visible,
      sort: entry.sort,
    });
  }

  const existingByButton = new Map<number, SysMenuButton[]>();
  for (const row of managed) {
    const key = Number(row.buttonId);
    const list = existingByButton.get(key) ?? [];
    list.push(row);
    existingByButton.set(key, list);
  }
  for (const row of managed) {
    const key = Number(row.buttonId);
    const entry = desired.get(key);
    const keep = entry !== undefined && existingByButton.get(key)?.[0] === row;
    if (!keep) {
      await SysRoleButton.remove({ configId: Number(row.id) }, true);
      await SysMenuButton.remove({ id: row.id }, true);
      continue;
    }
    const dirty =
      (row.label ?? null) !== entry.label ||
      (row.icon ?? null) !== entry.icon ||
      (row.position ?? null) !== entry.position ||
      Boolean(row.visible) !== entry.visible ||
      Number(row.sort) !== entry.sort;
    if (dirty) {
      await SysMenuButton.update(
        { id: row.id },
        {
          label: entry.label,
          icon: entry.icon,
          position: entry.position,
          visible: entry.visible,
          sort: entry.sort,
        },
      );
    }
  }
  for (const entry of desired.values()) {
    if (existingByButton.has(entry.buttonId)) {
      continue;
    }
    await SysMenuButton.create({
      ownerType: 'form',
      ownerId: formId,
      buttonId: entry.buttonId,
      label: entry.label,
      icon: entry.icon,
      position: entry.position,
      visible: entry.visible,
      sort: entry.sort,
    });
  }
}

/** 收集 rule 中 lcButton 内联自定义按钮键 */
export function collectRuleInlineButtonKeys(rule: unknown): string[] {
  const keys: string[] = [];
  walkRuleTree(rule, (node) => {
    if (node.type !== 'lcButton') {
      return;
    }
    const props = isPlainObject(node.props) ? (node.props as Record<string, unknown>) : {};
    if (typeof props.key === 'string' && props.key.trim() !== '') {
      keys.push(props.key.trim());
    }
  });
  return keys;
}

/** 旧 v2 自定义按钮脚本（AsyncFunction('api','ctx',script) 脚本体）→ $FNX 函数体（保留 api/ctx 与顶层 await） */
function legacyScriptToFnXBody(script: string): string {
  const body = script.replace(/\r\n/g, '\n');
  return ['const api = $inject.api;', 'const ctx = $inject.ctx;', 'await (async () => {', body, '})();'].join('\n');
}

/**
 * 保存前收口 rule 中 lcButton 的旧按钮目录引用（兼容 v2）：
 * - 引用旧自定义按钮（type=custom，含 script）→ 内联自定义按钮：`props.key` + 原 script 包装进 `on.click`
 *   （`$FNX:` 函数体，保留既有 on.click 依次执行），名称/图标缺省取按钮定义；
 * - 引用内置标准按钮目录定义（action:*）保留 buttonId 只读兼容（运行时按内置标准动作解析，不改变布局派生形状）；
 * - 引用不存在的按钮定义返回 400；已为内联/标准动作/无 buttonId 的节点不处理。
 * `usedKeys` 为表单内已用按钮键集合（跨表单级按钮与布局节点唯一），返回是否发生转换。
 */
export function convertLegacyRuleButtons(
  rule: unknown,
  catalog: ReadonlyMap<number, SysButton>,
  usedKeys: Set<string>,
): boolean {
  let changed = false;
  walkRuleTree(rule, (node) => {
    if (node.type !== 'lcButton') {
      return;
    }
    if (!isPlainObject(node.props)) {
      return;
    }
    const props = node.props as Record<string, unknown>;
    const rawId = props.buttonId;
    const id =
      typeof rawId === 'number'
        ? rawId
        : typeof rawId === 'string' && /^\d+$/.test(rawId.trim())
          ? Number(rawId.trim())
          : NaN;
    if (!Number.isSafeInteger(id) || id <= 0) {
      return;
    }
    const def = catalog.get(id);
    if (!def) {
      throw new ApiError(400, `按钮组件引用了不存在的按钮（ID：${id}）`);
    }
    if (parseInlineCustomButtonCode(def.code)) {
      return;
    }
    const action = standardButtonAction(def);
    if (action !== null && isFormStandardButtonAction(action)) {
      // 内置标准动作目录定义：保留旧引用（兼容既有布局派生与运行时时序）
      return;
    }
    if (def.type !== 'custom') {
      return;
    }
    const key = nextInlineButtonKey(def.code, usedKeys);
    delete props.buttonId;
    props.key = key;
    if (typeof props.label !== 'string' || props.label.trim() === '') {
      props.label = (def.name || '').trim() || '自定义按钮';
    }
    if (typeof props.icon !== 'string' || props.icon.trim() === '') {
      props.icon = (def.icon || '').trim();
    }
    const legacyBody = (def.script ?? '').trim();
    if (legacyBody !== '') {
      const currentOn = isPlainObject(node.on) ? { ...(node.on as Record<string, unknown>) } : {};
      const existingClick = typeof currentOn.click === 'string' ? currentOn.click.trim() : '';
      const existingBody = existingClick.startsWith(FNX_PREFIX) ? existingClick.slice(FNX_PREFIX.length) : '';
      const combined = existingBody
        ? `${legacyScriptToFnXBody(legacyBody)}\n${existingBody}`
        : legacyScriptToFnXBody(legacyBody);
      currentOn.click = assertFnXScript(`${FNX_PREFIX}${combined}`, '按钮组件事件「click」');
      node.on = currentOn;
    }
    changed = true;
  });
  return changed;
}

/**
 * 从 rule 的 lcButton 节点构造内联自定义按钮键：按旧按钮 code 规范化并在已用键集合中生成唯一键。
 * 供旧按钮迁移与目录引用自动转换复用。
 */
export function nextInlineButtonKey(source: string, used: Set<string>): string {
  const key = uniqueCustomButtonKey(source || 'button', used);
  used.add(key);
  return key;
}

export { sanitizeCustomButtonKey };
