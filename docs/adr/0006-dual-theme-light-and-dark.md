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
