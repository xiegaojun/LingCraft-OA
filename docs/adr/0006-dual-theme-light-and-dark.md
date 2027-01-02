# 双主题：深色「玄岩」+ 浅色

2026-12-18 决策（v2）：在 ADR-0005「玄岩 · 哑光控制台」基础上增加浅色主题，用户可在「设置」中切换，默认仍为深色。两套主题共用 `--lc-*` 语义令牌与实体哑光规则（crisp 描边、不使用 `backdrop-filter` / 玻璃效果），各自提供令牌值；Element Plus 组件主题与 ECharts、LogicFlow 等画布内 JS 调色板随主题同步切换；偏好按用户持久化并经本地缓存避免闪烁。

本决策仅取代 ADR-0005 中「仅深色」的表述；哑光方向、琥珀仅作交互指示、青色仅作品牌填充的规则继续有效。

## Considered Options

- **保持仅深色（ADR-0005 原状，否决）**：用户明确要求在设置中可切换亮色主题。
- **浅色直接用默认 Element Plus 浅色主题（否决）**：缺少与深色「玄岩」对应的哑光控制台辨识度，且绕过统一令牌。

## Consequences

- 新增主题令牌必须同时提供深/浅两套值；硬编码色值仍视为违规。
- JS 调色板（ECharts、LogicFlow）需按当前主题取色并在切换时重绘。

## 实现备注（v2 落地）

- `web/src/styles/desktop.css` 在 `html.dark` 与 `html:not(.dark)` 下各提供一套 `--desktop-*` / `--lc-*`；`console.css` 提供两套 `--el-*` 映射；画布调色板经 `web/src/utils/theme-tokens.ts` 的 `cssToken()` 读取并在主题切换时重绘；Mermaid 图表 `theme: 'auto'` 跟随应用主题（深色 `dark` / 浅色 `default`）。
- 例外：`vxe-table`（`fcVxeDataTable`）沿用 vxe 默认样式，未做双主题深度重皮肤（已知取舍，见 `docs/agents/form-create-parity.md`）。

**v3 备注（2026-12-20）**：

- 暗色主题 primary 按钮变蓝的根因：Element Plus `dark/css-vars.css` 的 `html.dark { --el-color-primary: #409eff }` 选择器权重高于 `console.css` 的 `:root`，且 `console.css` 没有 `html.dark` 级主色映射。修复口径：在 `html.dark`（浅色同）下把 `--el-color-primary` 映射到 `var(--lc-signal)`，全站 Element Plus 实心主色统一为 `--lc-signal`。（注：本条原先将派生色 `light-3/5/7/8/9`、`dark-2` 也一并映射为 `var(--lc-signal)`，引发 hover 黄底黄字与选中态不可读，已由 ADR-0016 取代；派生色恢复真实浅阶梯度。）
- 用户认为现浅色主题不好看，浅色主题经 `/prototype` 三变体比选，用户选定变体 A「暖石纸白 · 经典哑光」：只替换浅色主题令牌与样式风格，不改任何页面布局。令牌口径（`web/src/styles/desktop.css` / `console.css` 的 `html:not(.dark)`）：`--desktop-bg #ece6d9`（暖石）、`--desktop-surface #faf7f0`（纸白）、`--desktop-surface-raised #f3eee2`、`--desktop-surface-sunken #e4ddcd`、描边 `#d3c9b6/#a79b84`、文字 `#2a251c/#4c4538/#665d4d`；成功 `#1f7a4d`、危险 `#b4382e`；琥珀 `--lc-signal #f5a524` 仍为交互主色；浅色品牌色改为 `#0e7490` 并新增 `--lc-brand-ink`（品牌填充块前景：浅色 `#ffffff`、深色 `#0b0e14`）；图表与流程画布调色板、Element Plus 浅色令牌同步暖纸化；浅色桌面磁贴改用暖纸风格深色磁贴反白字（不引入青蓝系）。

**实施备注（v3 落地，票 #45）**：上述主色映射与浅色「暖石纸白」令牌已落地（`web/src/styles/desktop.css`、`console.css` 的 `html.dark` / `html:not(.dark)`），桌面壳 v3 同步将标签栏并入标题栏、移除列表显示方式、图片图标去磁贴底色；`vxeTable` 未深度双主题仍为已知取舍（见 `docs/agents/component-audit.md` §5.6），`docs/agents/form-create-parity.md` 已退役。

**v4 备注（2027-01-02，票 #152）**：`vxeTable` 已接入 vxe 官方深色主题——`stores/settings.ts` 的 `applyThemeClass` 统一同步 `VxeUI.setTheme`（`html[data-vxe-ui-theme]`），`console.css` 在 `html.dark` 下用 `--lc-*` 对 vxe 官方深色变量做少量底色/描边/文字对齐；浅色沿用 vxe 默认 light 主题。令牌级精修仍留作后续可选。
