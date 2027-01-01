# 表单设计器只在自有接缝修复配置写回，JSON 导入降级为只读导出

2027-01-01 决策：表单设计器基于 `@form-create/designer@3.6.0`，但 LingCraft 的扩展面板与保存载荷全部由自有代码维护。针对属性面板新增键、联动编辑器、表单事件与 JSON 导入四类「配置改了没保存上」问题，只在自有接缝修复（关闭 blur 才写回的 `updateConfigOnBlur`、联动编辑器显式写回、表单事件补齐 `settings.events` 持久化），不 fork 或整体替换上游设计器；上游 `JsonPreview` 的 deep watch 会无条件覆盖 CodeMirror 编辑内容，故禁用 JSON 导入、保留只读导出并在界面给出明确提示。

## Considered Options

- **局部覆盖上游 `JsonPreview` / `StructEditor` 以恢复 JSON 导入（否决）**：需维护上游组件补丁，跟随 3.6.0 升级易漂移，收益仅为一个可视化配置已覆盖的能力。
- **fork / 替换 `@form-create/designer`（否决）**：成本远高于缺陷本身，且会牵动 105 个组件的默认规则与属性面板。
- **把 JSON 导入列为待修缺陷继续保留入口（否决）**：用户能编辑但保存不上，比明确禁用更具误导性。

## Consequences

- 组件配置统一经「LingCraft 扩展」与原生属性面板可视化完成；JSON 面板仅用于查看/导出当前**表单规则**。
- 升级上游设计器时仍需回归自有接缝的写回链路（自动化用例见 `e2e/tests/` 与 `server/test/forms/`）。
