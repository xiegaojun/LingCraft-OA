import VxeUI from 'vxe-pc-ui';
import type { ThemeMode } from '@/types/api';

/**
 * vxe 官方主题同步的唯一接缝（#152 评审修复收敛）。
 *
 * 运行时 `vxe-pc-ui` 经 `export * from '@vxe-ui/core'` 重导出 `VxeUI.setTheme`
 * （写 `html[data-vxe-ui-theme]`），但 vxe-pc-ui / vxe-table 的公开 `.d.ts`
 * 均未声明该导出（`setTheme` 类型只存在于传递依赖 `@vxe-ui/core`，它不是 web
 * 的直接依赖，pnpm 严格 node_modules 下不可直接 import），因此在此做一次结构
 * 窄化封装；其余代码不得再对 vxe 包各自 `as unknown as` 窄化，也不得为了
 * `setTheme` 单独引入 `vxe-table`。
 */
const vxeSetTheme = (VxeUI as unknown as { setTheme: (theme: 'dark' | 'default') => unknown }).setTheme;

/** 同步 vxe 官方主题：深色传 'dark'，浅色传 'default'，使已渲染的 VXE 表格/分页即时换肤 */
export function syncVxeTheme(theme: ThemeMode): void {
  vxeSetTheme(theme === 'dark' ? 'dark' : 'default');
}
