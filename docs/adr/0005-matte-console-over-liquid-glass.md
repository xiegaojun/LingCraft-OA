# 视觉方向采用「玄岩 · 哑光控制台」，否决液态玻璃

2026-12-17 决策（用户反馈）：原 #18 的液态玻璃 / 毛玻璃方向被否决，改为「玄岩 · 哑光控制台」——深色实体不透明表面、crisp 1px 描边（`--lc-border` / `--lc-border-strong`）、等高线壁纸背景，全站不使用 `backdrop-filter` / 玻璃效果。交互强调色严格分工：琥珀 `#f5a524` 仅作交互指示（活动项短指示条、状态点、聚焦下划线、键盘聚焦光环、主按钮填充）；青色 `#22d3ee` 仅作品牌填充（图标/头像/登录按钮/任务栏品牌标记），图标磁贴 `tile-0..5` 不含青蓝系。桌面壳无顶栏，底部为 52px 任务栏（含品牌标记、菜单搜索、已打开窗口、时钟与当前用户/退出登录）；原 Dock 概念统一改称「任务栏」（见 `GLOSSARY.md`）。登录页为左右分屏：左侧深色品牌墙（等高线 + 产品预览），右侧浅色登录表单（仅控制台路由启用 `html.dark`）。设计令牌集中在 `web/src/styles/desktop.css` 的 `:root`（`--desktop-*` 基础令牌 + `--lc-*` 语义别名），组件主题与页面骨架在 `web/src/styles/console.css`。

## Considered Options

- **液态玻璃 / 毛玻璃（原方向，否决）**：半透明模糊表面依赖 `backdrop-filter`，在低端设备/长列表上性能差、文字对比度不稳，且用户明确反馈不喜该风格。
- **保持默认 Element Plus 浅色控制台（否决）**：缺少「类桌面系统」的辨识度，也不满足深色桌面壳的视觉定位。

## Consequences

- 新 UI 一律使用 `--lc-*` 令牌与实体表面；`backdrop-filter` 视为违规（可在 code-review 中直接指出）。
- ECharts 看板、LogicFlow 画布等 JS 调色板需与令牌手工同步。
- 之后若再调整视觉方向，应新增 ADR 覆盖本决策，并同步更新 `README.md`、`GLOSSARY.md` 与 `CODING_STANDARDS.md`。
