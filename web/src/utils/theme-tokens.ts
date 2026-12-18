/**
 * 读取当前主题（html.dark / html.light）下的 --lc-* 语义令牌值。
 * 画布内的 JS 调色板（ECharts、LogicFlow 节点/连线等）无法读取 CSS 变量，
 * 在渲染或主题切换重绘时通过本函数从根元素取色，保证与 desktop.css 的两套 --lc-* 令牌同步。
 */
export function cssToken(name: string): string {
  if (typeof window === 'undefined') return '';
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}
