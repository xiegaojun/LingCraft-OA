/**
 * 扁平彩色应用图标键白名单（v5 票 #76，样例 docs/design/v5-samples/icons.html）。
 * 14 枚纯色圆角方砖 + 白色图形的内联 SVG 应用图标，键名与样例 apps[].id 一致；
 * 菜单 iconType=svg 的服务端校验与前端选择器/渲染共用同一合法名单（与 element-icons.ts 同构）。
 * 色板/造型为图标资产，前端注册表见 web/src/utils/svg-icons.ts。
 */
export const SVG_ICON_NAMES: readonly string[] = [
  'app',
  'file',
  'flow',
  'form',
  'kanban',
  'org',
  'profile',
  'release',
  'role',
  'setting',
  'trash',
  'user',
  'view',
  'workbench',
];

const SVG_ICON_NAME_SET = new Set(SVG_ICON_NAMES);

/** 是否为合法的扁平彩色应用图标键 */
export function isSvgIconName(value: string): boolean {
  return SVG_ICON_NAME_SET.has(value);
}
