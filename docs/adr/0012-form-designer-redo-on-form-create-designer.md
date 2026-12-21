# 表单设计整体重做：以 @form-create/designer 原生界面为主体，运行时改用 @form-create/element-ui

2026-12-20 决策（v3）：放弃 v2 的混合方案（仅内嵌 FcDesigner 画布，外层工具栏、右侧多段面板与表单运行时渲染器均自研，并隐藏原生表单配置）。设计器直接启用 `@form-create/designer`（MIT 3.6.0）完整原生界面——左侧模块栏（保留组件/JSON，关闭 AI、多语言等不需要模块）、组件/结构树页签、顶部工具栏、右侧「组件 / 表单」双页签（属性/校验/样式/事件/联动）；原生「表单配置」中嵌入 LingCraft 项（启用草稿、合并保存与提交、绑定流程及需保留的表单级按钮/事件配置）。与官方原生重叠的组件统一采用原生实现并退役自研同类，旧表单/记录自动映射；仅官方缺失的 LingCraft 业务组件（用户/部门/角色选择、关联表单、流水号、审批记录、隐藏域+带出、表格表单增强族、图表/Mermaid、城市/地图、按钮业务组件等）注册为自定义组件。表单运行时改用 `@form-create/element-ui` 渲染 rule JSON，现有草稿/合并提交/审批/按钮/JS API/公式联动/字段演进等能力经适配层保留；后端仍做受控 DDL 与安全校验，保存时从 rule 派生字段列；旧 fields/layout 表单打开时自动转换为 rule JSON。

## Considered Options

- **只把设计器外壳换成原生，运行时继续自研渲染器（否决）**：组件配置与运行时行为易漂移、同类逻辑需双份维护，且无法真正「以该项目为基础」。
- **维持 v2 混合外层（否决）**：用户明确要求整块重做并以 form-create-designer 的页面结构、功能模块、组件、组件配置、表单配置为基础。

## Consequences

- 重做前先交付组件审计清单（对照 v2 全部调色板组件 × 配置项与旧数据映射，逐项给出「齐全 / 可用 / 好用」结论与缺口修复项），实施验收按清单逐组通过并配 E2E；自研交互明显更好用时以「好用」为准保留或增强。
- ADR-0003 的技术栈结论（Vue 3 + Element Plus + form-create 族）不变，本 ADR 取代其实现路线；`docs/agents/form-create-parity.md` 的逐项复刻口径不再作为 v3 基准，由组件审计清单接替。
- 表单侧「按钮」业务组件同样支持内联自定义按钮（与视图共用事件配置）。


## 实施备注（v3 落地）

- **#56 组件审计**：`docs/agents/component-audit.md` 盘点 v2 110 个调色板组件（46 采用官方原生 / 64 保留 LingCraft 自定义 / 16 项自研同类退役，并列出 12 项已知取舍 §5.6）；`docs/agents/form-create-parity.md` 顶部加退役指针，仅作 v2 历史记录。
- **#57 rule 契约**：`form_def.rule` 存 `{ rule, option }`；扩展键 `props.lcHidden`/`props.lcComputed`/`props.lcProps`、`$FNX:` 事件、`control` 条件；`fields/layout` 作为读模型由 rule 派生并做受控 DDL；旧表单打开自动转换，字段列名与记录值格式不变。
- **#58 设计器原生重做**：`@form-create/designer` 完整原生界面（左侧组件/JSON 模块、组件/结构树、顶部工具栏、右侧组件/表单双页签），原生「表单配置」嵌入 LingCraft 项（启用草稿、合并保存与提交、绑定流程、表单级内联按钮/事件），LingCraft 业务组件与 Pro 组件族注册为自定义拖拽规则；布局模板 `lcCol3`/`lcCol4`/`lcTable43` 生成官方 `fcRow`/`fcTable` 结构。
- **#59 运行时切换**：表单运行时改为 `@form-create/element-ui` 渲染 rule，LingCraft 适配层保留审批/草稿/权限外壳、`$inject{api,ctx,self,args}` 脚本、子表单/表格表单、业务组件（用户/部门/角色/关联表单/流水号/审批记录/隐藏域+带出等）；旧记录值格式保持兼容。
- **#62 组件对齐**：审计清单 §5.5 收口——`upload` 旧值形态与文件域、`fcEditor` DOMPurify 清洗薄封装、`signaturePad`、树/穿梭/级联默认键、`dateRange` 类型与 `format`、`colorPicker` 格式、`inputNumber` 精度 0-4、业务组件配置面板、嵌套表格表单 `LcSubFieldsConfig`、`tableForm.copyable`；表单内联自定义按钮与视图共用事件配置与 `menu:<menuId>:custom:<key>` 权限码。
- **已知取舍**：审计清单 §5.6 列出的 12 项限制（如 `select.remote/allowCreate`、`slider.range`、`elTreeSelect.multiple`、`switch.activeValue`、子表单嵌套、`password` 脱敏等）为 v3 明确不做项；`vxeTable` 未深度双主题、`FcTdtMapPicker` 有 Key 路径未自动化实测沿用 v2 记录。
