import type {
  ButtonItem,
  FormButtonLayoutNode,
  FormButtonPosition,
  FormButtonStyle,
  FormLayoutNode,
} from '@/types/api';
import { customButtonCode, effectiveButtonCode, menuButtonCode, standardButtonAction } from '@/utils/button';

/** 按钮权限码 helper 单一实现在 `@/utils/button`（与服务端 button_grants 契约一致），此处按表单运行时需要 re-export */
export { customButtonCode, effectiveButtonCode, menuButtonCode, standardButtonAction };

/** 按钮节点本地样式选项（映射 Element Plus 按钮类型） */
export const FORM_BUTTON_STYLE_OPTIONS: ReadonlyArray<{ value: FormButtonStyle; label: string }> = [
  { value: 'default', label: '默认' },
  { value: 'primary', label: '主要' },
  { value: 'success', label: '成功' },
  { value: 'warning', label: '警告' },
  { value: 'danger', label: '危险' },
  { value: 'info', label: '信息' },
];

/** 按钮节点在表单内的位置选项 */
export const FORM_BUTTON_POSITION_OPTIONS: ReadonlyArray<{ value: FormButtonPosition; label: string }> = [
  { value: 'formInline', label: '表单内联' },
  { value: 'formFooter', label: '表单底部' },
];

/** 表单内联标准动作按钮（v3 固定内置语义） */
export const FORM_STANDARD_ACTIONS = ['save', 'saveDraft', 'submit', 'reset'] as const;
export type FormStandardAction = (typeof FORM_STANDARD_ACTIONS)[number];

export const FORM_STANDARD_ACTION_LABELS: Readonly<Record<string, string>> = {
  save: '保存',
  saveDraft: '保存草稿',
  submit: '提交审批',
  reset: '重置',
};

export interface RuntimeButtonDisplay {
  /** 旧按钮目录按钮定义（内联标准动作/内联自定义按钮节点为 null） */
  button: ButtonItem | null;
  /** 有效权限码 */
  code: string;
  /** data-testid 后缀（旧目录 code / action:<动作> / custom:<按钮键>） */
  testId: string;
  /** 标准动作键（内置标准动作或旧目录标准按钮） */
  action: string | null;
  /** 内联自定义按钮键 */
  key: string | null;
  /** 是否自定义按钮（旧目录自定义按钮或内联自定义按钮） */
  custom: boolean;
  /** 旧目录自定义按钮脚本（内联自定义按钮脚本在节点 events.click） */
  script: string | null;
  /** 生效显示名称（本地覆盖优先，否则取按钮定义/内置动作名称） */
  label: string;
  /** 生效图标（仅本地配置；空串 = 真无图标，不回退按钮定义图标） */
  icon: string;
  buttonStyle: FormButtonStyle;
}

/**
 * 解析按钮节点的运行时展示，无权限/定义隐藏/不存在时返回 null（不渲染）：
 * - 内联自定义按钮（key）：权限码 `menu:<menuId>:custom:<key>`，`customMenuIds` 提供时按其中的表单菜单上下文校验
 *   （表单内联自定义按钮配置 ownerType=form 只解析到指向该表单的表单菜单；视图入口打开表单时窗口菜单是视图菜单）；
 * - 内联标准动作按钮（action）：权限码 `menu:<menuId>:<动作键>`；
 * - 旧目录按钮引用（buttonId）：按按钮定义类型计算有效权限码（兼容 v2）。
 * `buttons` 为全局按钮目录按 id 索引的映射。
 */
export function resolveButtonDisplay(
  node: Pick<FormButtonLayoutNode, 'buttonId' | 'action' | 'key' | 'label' | 'icon' | 'buttonStyle'>,
  buttons: Record<number, ButtonItem>,
  menuId: number,
  hasButton: (code: string) => boolean,
  customMenuIds?: readonly number[],
): RuntimeButtonDisplay | null {
  if (node.key) {
    const key = node.key;
    const candidates = customMenuIds ?? [menuId];
    const code = candidates.map((candidate) => customButtonCode(candidate, key)).find((item) => hasButton(item));
    if (!code) {
      return null;
    }
    return {
      button: null,
      code,
      testId: `custom-${key}`,
      action: null,
      key,
      custom: true,
      script: null,
      label: node.label || '自定义按钮',
      icon: node.icon || '',
      buttonStyle: node.buttonStyle,
    };
  }
  if (node.action) {
    const code = menuButtonCode(menuId, node.action);
    if (!hasButton(code)) {
      return null;
    }
    return {
      button: null,
      code,
      testId: `action:${node.action}`,
      action: node.action,
      key: null,
      custom: false,
      script: null,
      label: node.label || FORM_STANDARD_ACTION_LABELS[node.action] || node.action,
      icon: node.icon || '',
      buttonStyle: node.buttonStyle,
    };
  }
  const button = buttons[node.buttonId];
  if (!button || button.visible === false) {
    return null;
  }
  const code = effectiveButtonCode(button, menuId);
  if (!hasButton(code)) {
    return null;
  }
  const action = standardButtonAction(button);
  const custom = button.type === 'custom';
  return {
    button,
    code,
    testId: button.code,
    action,
    key: null,
    custom,
    script: custom ? (button.script ?? null) : null,
    label: node.label || button.name,
    // 表单按钮 icon 为空 = 真无图标（不回退按钮目录默认图标）
    icon: node.icon || '',
    buttonStyle: node.buttonStyle,
  };
}

/** 递归收集布局中配置在表单底部（formFooter）的按钮节点 */
export function collectFooterButtonNodes(nodes: FormLayoutNode[]): FormButtonLayoutNode[] {
  const result: FormButtonLayoutNode[] = [];
  const walk = (list: FormLayoutNode[]): void => {
    for (const node of list) {
      if (node.type === 'button') {
        if (node.position === 'formFooter') {
          result.push(node);
        }
      } else if (node.type === 'group') {
        walk(node.children);
      } else if (node.type === 'grid') {
        node.cells.forEach((cell) => walk(cell));
      } else if (node.type === 'tabs') {
        node.tabs.forEach((tab) => walk(tab.children));
      } else if (node.type === 'flex' || node.type === 'flex2' || node.type === 'cell' || node.type === 'inlineForm') {
        walk(node.children);
      }
    }
  };
  walk(nodes);
  return result;
}
