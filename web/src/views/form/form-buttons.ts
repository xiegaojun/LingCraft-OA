import type {
  ButtonItem,
  FormButtonLayoutNode,
  FormButtonPosition,
  FormButtonStyle,
  FormLayoutNode,
} from '@/types/api';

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

/** 标准按钮动作键：内置目录 `action:<action>` 或 v1 遗留 `menu:<menuId>:<action>`；其它返回 null */
export function standardButtonActionOf(button: Pick<ButtonItem, 'type' | 'code'>): string | null {
  if (button.type !== 'standard') {
    return null;
  }
  const match = /^(?:action|menu:\d+):([A-Za-z0-9_-]+)$/.exec(button.code);
  return match ? match[1] : null;
}

/** 标准按钮在某菜单上下文中的有效权限码 `menu:<menuId>:<动作键>`（与服务端 effectiveButtonCode 一致） */
export function menuButtonCode(menuId: number, action: string): string {
  return `menu:${menuId}:${action}`;
}

/**
 * 按钮在当前菜单上下文中的有效权限码：
 * - 标准按钮：`menu:<menuId>:<动作键>`；
 * - 自定义按钮：按钮定义 code（与菜单无关，与后端 effectiveButtonCode 一致）。
 */
export function effectiveButtonCode(button: Pick<ButtonItem, 'type' | 'code'>, menuId: number): string {
  const action = standardButtonActionOf(button);
  return action === null ? button.code : menuButtonCode(menuId, action);
}

export interface RuntimeButtonDisplay {
  button: ButtonItem;
  /** 有效权限码 */
  code: string;
  /** 生效显示名称（本地覆盖优先，否则取按钮定义名称） */
  label: string;
  /** 生效图标（本地覆盖优先，否则取按钮定义图标） */
  icon: string;
  buttonStyle: FormButtonStyle;
}

/**
 * 解析按钮节点的运行时展示：按钮定义存在且未隐藏、且当前用户拥有有效权限码时返回展示信息，否则返回 null（不渲染）。
 * `buttons` 为全局按钮目录按 id 索引的映射。
 */
export function resolveButtonDisplay(
  node: Pick<FormButtonLayoutNode, 'buttonId' | 'label' | 'icon' | 'buttonStyle'>,
  buttons: Record<number, ButtonItem>,
  menuId: number,
  hasButton: (code: string) => boolean,
): RuntimeButtonDisplay | null {
  const button = buttons[node.buttonId];
  if (!button || button.visible === false) {
    return null;
  }
  const code = effectiveButtonCode(button, menuId);
  if (!hasButton(code)) {
    return null;
  }
  return {
    button,
    code,
    label: node.label || button.name,
    icon: node.icon || button.icon || '',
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
