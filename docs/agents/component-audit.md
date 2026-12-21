# 表单组件审计清单（齐全 / 可用 / 好用）

> 票：#56（文档交付，作为表单重做各票的验收基准）。
> 对照基准：v2 实际实现 + 官方 `@form-create/designer` 3.6.0（`src/config/rule/*`、`src/config/base/*`、`EventConfig.vue`、`FcDesigner.vue`）与 `@form-create/element-ui` 3.3.6（含 `@form-create/core` 3.3.6 的 rule/control 解析）。
> 后续关联票：#57 表单 rule 契约与服务端适配（含旧表单自动转换）、#58 表单设计器原生重做、#59 表单运行时切换与适配、#61 视图自定义按钮与共享事件配置、#62 表单组件对齐与审计修复。
> **退役声明**：`docs/agents/form-create-parity.md`（v2 复刻差异清单）自本清单起退役，仅作 v2 历史记录保留；v3 以本清单为组件口径与验收基准（已在 parity 文件顶部加退役指针，票 #66 复核确认）。
> **归档/验收状态（票 #66 收尾）**：本清单作为 v3 组件口径与验收基准已归档——#56 交付清单，#57/#58/#59/#62 按清单完成并验收（实施结果见 `docs/agents/implementation-status.md` v3 段）；§5.6 的 12 项已知取舍为 v3 长期口径；后续增强请从新 issue 出发。

## 0. 审计口径与统计摘要

### 0.1 三档结论定义

结论以 **v3 目标形态**（官方 `@form-create/designer` 原生设计器 + `@form-create/element-ui` 原生运行时 + rule JSON 契约 + LingCraft 适配层）为评价对象；v2 现状只用于说明差异与旧数据映射。

- **齐全**：该组件在「属性、校验、样式、事件、联动/公式、数据读写、旧数据映射」各维度对照官方能力与 v2 已有能力是否完整。取值：`是` / `部分`（有明确缺口并列入第 5 节修复清单）/ `否`。
- **可用**：按本清单的归属与映射落地后（#57/#58/#59/#62 完成后），能否在设计器拖入/配置/保存/重开，并在运行时正常读写、与旧记录兼容。取值：`是` / `部分`（需较大适配或有明确限制）/ `否`。
- **好用**：配置与使用体验（对照官方原生与 v2 自研交互，取更优者）。取值：`好` / `中` / `差`。

### 0.2 统计摘要

| 口径 | 数量 | 说明 |
| --- | --- | --- |
| v2 调色板组件总数 | **110** | `web/src/views/form/designer-rules.ts` 的 `DESIGNER_MENU`：原子 24、组合 11、业务 11、高级表单 12、数据/表格 3、图表 10、Mermaid 9、弹层 2、辅助 9、展示 14、模板 5 |
| 采用官方原生（含替换 v2 自研同类） | **46** | 原子 24、组合 7、业务 1（子表单→官方 `group`）、高级表单 2（`tableForm`/`tableFormPro`→官方 `tableForm`）、辅助 9、模板 3 |
| 保留 LingCraft 自定义组件 | **64** | 组合 4（Pro 布局族）、业务 10、高级表单 10、数据/表格 3、图表 10、Mermaid 9、弹层 2、展示 14、模板 2 |
| 显式退役的 v2 自研同类/包装 | **16** | 见 1.2（`lcDateTime`、`lcMultiSelect`、`grid`/`tabs`/`group`/`collapse`/`table` 节点、`subform` 自定字段、表格表单自定 schema、轻量富文本、自研签名、`auxButton`/`auxButtonGroup`、自研 `html`/`image` 节点、模板生成的旧结构） |
| 表单级配置审计项 | **10** | 启用草稿、合并保存与提交、绑定流程、表单按钮、表单事件、表单基础配置（标签/尺寸等）、校验/样式/props/联动/公式横切配置、字段演进、JSON 导入导出、提交/重置按钮（含在表单基础配置内单列） |
| 已知取舍（首版明确不做/限制） | **12** | 见 5.6（如 `select.remote/allowCreate`、`slider.range`、`elTreeSelect.multiple`、`switch.activeValue`、子表单嵌套、password 脱敏等） |

**主要缺口 Top 8**（按影响面排序）：

1. **rule JSON 契约与派生**（#57）：服务端目前只接受 v2 规范化 `fields/layout`；需改为以 rule JSON 为准并派生字段列/受控 DDL，同时兼容旧表单/旧记录（字段列名=`field` 不变、值格式不变）。
2. **事件脚本格式统一**（#57/#59/#61）：v2 为 `AsyncFunction('api','ctx', code)` 脚本体；官方 designer 事件为 `on: { change: '$FNX:function change($inject){...}' }`（`$inject = {api(官方), self, args}`）。需统一为共享事件配置弹窗（`function xxx($inject)`，`$inject` 注入 LingCraft `{api, ctx}` + `self/args`），运行时由适配层解析执行，旧脚本自动包装迁移。
3. **校验规则对齐**（#57/#62）：v2 仅 `minLength/maxLength/pattern/custom(正则)`；官方 `validate` 还有 `string/url/email/number/integer/float/array/pattern` 及函数校验。需白名单化（拒绝函数校验），并让记录写入按同一规则执行。
4. **表格表单/子表单命名与原生替换**（#57/#58/#62）：官方 designer 中 `group`=子表单、`subForm`=分组、`tableForm`=表格表单，与 v2 命名正好相反/不同，极易写错；`tableForm` 基础形态改用官方原生（`tableFormColumn` 子规则），`tableFormPro/nested*/infinite*` 保留自定义。
5. **上传值形态适配**（#59/#62）：官方 `upload`（fc-upload）值为 URL 字符串数组，v2 旧值/列 JSON 为 `{id,name,url}[]` 且接文件域 `/api/files/upload`（`source=business`、带认证头）；需运行时适配组件保留旧值形态与文件域。
6. **富文本/手写签名/设计器内置运行时组件注册**（#59/#62）：官方 `fcEditor`（wangEditor）、`signaturePad`、`fcTitle`、`fcTable`、`tableForm` 等组件由 designer 包自带并注册在 designer 的 formCreate 实例上，运行时需自行注册（避免引入 designer 根入口的 codemirror/vuedraggable 等依赖）；富文本 Web 输出需扩展 DOMPurify 白名单，HTML 节点必须保留清洗（官方 `html` 为 innerHTML 直出）。
7. **表单按钮模型切换**（#58/#62）：v3 已移除按钮管理应用与菜单按钮配置（#47/#48），按钮定义只保留只读目录 `/api/buttons/catalog`（#66：旧自定义按钮启动迁移并清理无引用残留）；表单设置里「从按钮目录选按钮」及布局按钮节点 `buttonId` 需迁为「标准按钮固定动作 + 内联自定义按钮（#61 共享事件配置）」，旧自定义按钮 script 包装为 `click` 事件迁移。
8. **联动/公式与原生 control/computed 的兼容**（#57/#59）：v2 为 `control: {show, disable}` 条件组（15 运算符、and/or）与安全白名单公式 `computed`；官方为 `control: [{rule, condition, value, method, handle}]`（`handle` 可为 `$FNX:` 函数）与函数式 `computed`。需保持 LingCraft「条件行 + 安全公式」的好用配置面板，并序列化/编译为原生可执行形态。

### 0.3 v3 rule JSON 命名约定（供 #57/#58/#59/#62 统一）

- **原生组件**：`rule.type` 取官方 designer 规则产物类型（如 `input`、`textarea`、`select`、`datePicker`、`timePicker`、`fcRow`、`col`、`elTabs`、`elTabPane`、`elCard`、`elCollapse`、`elCollapseItem`、`subForm`（分组）、`group`（子表单）、`tableForm`、`tableFormColumn`、`elButton`、`elButtonGroup`、`elDivider`、`elAlert`、`elTag`、`elImage`、`fcTitle`、`html`、`fcTable`、`space`（产物为 `type:'div', native:true`）、`text`（产物为 `type:'div', native:true`）、`signaturePad`、`fcEditor`、`upload`、`elTransfer`、`tree`、`elTreeSelect`、`cascader`、`radio`、`checkbox`、`switch`、`rate`、`slider`、`colorPicker`、`inputNumber`）。设计器 `getRule()` 会保留 `_fc_drag_tag`（官方规则下等于规则名，如 `space`/`password`/`dateRange`），服务端派生时可用于区分 `type` 相同的规则（`password` 产物是 `input`+`props.type=password`；`dateRange` 产物是 `datePicker`+`props.type`；`space`/`text` 产物是 `div`）。
- **LingCraft 自定义组件**：`rule.type` 统一为 `lc` 前缀标识（与 v2 拖拽规则名/`lcBizType` 一致，如 `lcUserSelect`、`lcUserPicker`、`lcRelation`、`lcSerial`、`lcHidden`、`lcApprovalRecord`、`lcButton`、`lcMention`、`lcSegmented`、`lcCity`、`lcTdtMap`、`lcId`、`lcValue`、`lcStepForm`、`lcNestedTableForm`、`lcNestedSubTableForm`、`lcInfiniteTableForm`、`lcDataTable`、`lcVxeDataTable`、`lcDataSelect`、`lcFlex`、`lcFlex2`、`lcCell`、`lcInlineForm`、`lcChart`/`lcLineChart`…（按图表类型）、`lcFlowDiagram`…（按 Mermaid 类型）、`lcDialog`、`lcDrawer`、`lcStatistic`、`lcLink`、`lcTooltip`、`lcWatermark`、`lcAvatar`、`lcDescriptions`、`lcParagraph`、`lcMarkdown`、`lcBarcode`、`lcQrcode`、`lcAudio`、`lcVideo`、`lcIframe`、`lcDropdown`、`lcChineseAmount`、`lcDuration`）。业务配置放 `props`（如 `targetFormId`、`serialPrefix`、`multiple`、`subFields`、`nestedSubFields`、`rowConfig`、`tableConfig`、`options`、`data`、`tableConfig` 等），字段列名=`rule.field`（与旧 `FormField.name` 相同）。
- **旧 designer 规则识别**：旧 JSON 导入时按 `_fc_drag_tag` 与 `props.lcBizType` 识别自定义组件（沿用 v2 `detectBusinessType` 思路）。
- **结构字段**（designer `getRule()` 产物，务必按此解析）：分组 `subForm` 与子表单 `group` 的子节点在 `props.rule`（不是 `children`）；`tableForm` 的列在 `props.columns[].rule`（列项 `{label, required, hidden, align, style:{width,color}, rule:[...]}`）；`fcRow`/`elTabs`/`elCollapse`/`elCard`/`elButtonGroup` 用 `children`；`fcTable` 用 `props.rule`（`{row, col, layout, ...}`）+ 带 `slot: '行:列'` 的 `children`。

---

## 1. 最终组件策略与归属总表

### 1.1 归属原则

1. 与官方 `@form-create/designer` 3.6.0 拖拽规则/运行时组件重叠的，统一采用官方原生实现，退役自研同类；旧表单/旧记录由 #57 转换器 + #59 运行时适配自动映射，字段列名与值格式不变。
2. 官方开源 3.6.0 缺失的组件（LingCraft 业务组件、Pro 复刻组件族、图表/Mermaid、展示/布局/模板/弹层、表格表单 Pro 变体）保留为 LingCraft 自定义组件，用 `FcDesigner.addDragRule`/`FcDesigner.component` 注册进原生设计器、用 `formCreate.component` 注册进原生运行时。
3. 自研交互明显更好用的（条件行配置联动、安全公式、带出字段映射、子表单列配置、字段演进、图表/展示 JSON 配置、事件共享弹窗）保留并接入原生设计器右侧/表单配置页签，不为换而换。
4. 与列类型/记录校验冲突的原生属性（如 `slider.range`、`switch.activeValue/inactiveValue`、`elTreeSelect.multiple`、`input.type` 非 `text`、`select.remote/allowCreate`）首版在设计器隐藏并由服务端 400 兜底，记入 5.6 已知取舍。

### 1.2 退役的 v2 自研同类/包装（16 项）

| # | v2 自研项 | 退役后 | 旧数据映射 |
| --- | --- | --- | --- |
| 1 | `lcDateTime` 拖拽包装 | 官方 `datePicker`（`props.type='datetime'`） | 旧 `datetime` 字段 → `datePicker`，`format=valueFormat='YYYY-MM-DD HH:mm:ss'`；DATETIME 列不变 |
| 2 | `lcMultiSelect` 拖拽包装 | 官方 `select`（`props.multiple=true`） | 旧 `multiSelect` → `select(multiple)`；JSON 列不变 |
| 3 | `grid` 布局节点（`cols`+`cells`）与分栏包装 | 官方 `fcRow`+`col` | `cols:N` → N 个 `col`（span=24/N 取整，N=1..6）；`cells[i]` → 第 i 个 col 的 children |
| 4 | `tabs` 布局节点 | 官方 `elTabs`+`elTabPane` | `tabs[i]` → `elTabPane{props:{label}, children}` |
| 5 | `group` 布局节点（`lcGroup` 与 `elCard` 共用） | 官方 `subForm`（分组）/ `elCard` | 旧 `group{title, children}` → `subForm{title, props:{rule: children}}`；需要卡片外观时改用 `elCard` |
| 6 | `collapse` 布局节点 | 官方 `elCollapse`+`elCollapseItem` | `items[i]` → `elCollapseItem{props:{title}, children}` |
| 7 | `table` 布局节点与 `lcTable` | 官方 `fcTable` | `{cols, cells}` → `fcTable{props:{rule:{row:ceil(n/cols), col:cols}}}`，children 带 `slot:'行:列'`；获得 `colspan/rowspan` |
| 8 | `lcSubform` 拖拽包装与 `subform` 自定字段 | 官方 `group`（子表单） | 旧 `subform` 字段 → `{type:'group', field, title, props:{rule:[子字段规则]}}`；行值 JSON 数组（键=子字段名）不变；子字段元数据由子规则派生 |
| 9 | `lcTableForm`/`lcTableFormPro` 自定 schema | 官方 `tableForm`（+ LingCraft 扩展） | 旧 `tableForm`/`tableFormPro` → `{type:'tableForm', field, props:{min, max, addable, deletable, showIndex, filterEmptyColumn, copyable?}, columns:[{label, required, align, style, rule:[子字段规则]}]}`；行值 JSON 数组不变 |
| 10 | v2 轻量富文本（contenteditable） | 官方 `fcEditor`（wangEditor v4） | 旧 `richText` → `fcEditor`，HTML 值/MEDIUMTEXT 列不变 |
| 11 | v2 自研手写签名 canvas | 官方 `signaturePad`（`signature_pad`） | 旧 `signaturePad` 值（PNG data URL）/MEDIUMTEXT 列不变 |
| 12 | `auxButton` 布局节点 | 官方 `elButton` | `{label, buttonStyle, events.click}` → `elButton{children:[label], props:{type:buttonStyle}, on:{click:'$FNX:...'}}` |
| 13 | `auxButtonGroup` 布局节点 | 官方 `elButtonGroup`+`elButton` | `buttons[i]` → `elButton` children |
| 14 | `html` 自研节点 | 官方 `html`（保留 DOMPurify 清洗） | `{content}` → `html` 规则的 `formCreateChild`/内容；渲染前清洗 |
| 15 | `image` 自研节点 | 官方 `elImage` | `{src, alt, width}` → `elImage{props:{src, alt}, style:{width}}`；src 白名单保留 |
| 16 | `col3`/`col4`/`table43` 模板生成的自定 `grid`/`table` 结构 | 直接生成官方 `fcRow`/`fcTable` 结构 | 拖入即原生结构，无旧数据（模板不落库） |

其余 v2 规整节点（`text`、`title`、`divider`、`alert`、`tag`、`space`、`tabs` 以外的布局等）原本即对应官方规则名，直接归一为官方 rule 结构；v2 规范化 `fields/layout` schema 不再作为设计态来源（降级为服务端从 rule 派生的读模型）。

### 1.3 保留的 LingCraft 自定义组件（64 项）

| 分组 | 组件（v2 标识 → v3 `rule.type` 建议） | 保留理由 |
| --- | --- | --- |
| 组合（4） | `lcFlex`、`lcFlex2`、`lcCell`、`lcInlineForm` | 官方 Pro 布局能力，开源 3.6.0 无对应规则；自定 schema 旧数据量大，保留节点结构（`children` 原样沿用） |
| 业务（10） | `lcUserSelect`、`lcDeptSelect`、`lcUserPicker`、`lcDeptPicker`、`lcRolePicker`、`lcRelation`、`lcSerial`、`lcHidden`、`lcApprovalRecord`、`lcButton` | 依赖 LingCraft 组织/用户/部门/角色/表单数据与权限、带出字段、后端流水号、流程审批记录、按钮权限与事件脚本；官方无对应业务组件 |
| 高级表单（10） | `lcMention`、`lcSegmented`、`lcCity`、`lcTdtMap`、`lcId`、`lcValue`、`lcStepForm`、`lcNestedTableForm`、`lcNestedSubTableForm`、`lcInfiniteTableForm` | Pro 组件/业务组件，官方开源 3.6.0 无拖拽规则；`el-mention`/`el-segmented` 虽在 Element Plus 2.14 存在，但设计器与值语义由 LingCraft 自定 |
| 数据/表格（3） | `lcDataTable`、`lcVxeDataTable`、`lcDataSelect` | Pro 复刻自定 `tableConfig`/弹窗选择语义，官方无对应规则 |
| 图表（10） | `lcLineChart`、`lcAreaChart`、`lcBarChart`、`lcStripeChart`、`lcPieChart`、`lcFunnelChart`、`lcGaugeChart`、`lcRadarChart`、`lcScatterChart`、`lcCustomChart` | 展示类节点（不建列），沿用 ECharts 适配器与主题调色板 |
| Mermaid（9） | `lcFlowDiagram`、`lcSequenceDiagram`、`lcClassDiagram`、`lcStateDiagram`、`lcQuadrantDiagram`、`lcMindmapDiagram`、`lcTimelineDiagram`、`lcPacketDiagram`、`lcKanbanDiagram` | 展示类节点，沿用 Mermaid 适配器与 strict 安全配置 |
| 弹层（2） | `lcDialog`、`lcDrawer` | 官方开源无对应拖拽规则；children 字段随主表单保存 |
| 展示（14） | `lcStatistic`、`lcLink`、`lcTooltip`、`lcWatermark`、`lcAvatar`、`lcDescriptions`、`lcParagraph`、`lcMarkdown`、`lcBarcode`、`lcQrcode`、`lcAudio`、`lcVideo`、`lcIframe`、`lcDropdown` | 展示/辅助节点（不建列），含 URL/HTML 白名单与主题令牌 |
| 模板（2） | `lcChineseAmount`、`lcDuration` | 自定展示节点（静态值或按来源字段换算），官方 Pro 模板语义不同 |

### 1.4 关键旧类型 → 新规则映射（字段/节点，列与值不变）

> 服务端派生字段类型时按本表；`rule.field` 必须等于旧 `FormField.name`，物理列与数据不动。

| v2 字段类型/节点 | v3 rule（由设计器 `getRule()` 产出的形态） | 派生字段类型 / 列类型（不变） |
| --- | --- | --- |
| `input` | `{type:'input', field, title, props:{...}}` | `input` / VARCHAR(255) |
| `textarea` | `{type:'textarea'}` | `textarea` / TEXT |
| `password` | `{type:'input', props:{type:'password'}}` | `password` / VARCHAR(255) |
| `number` | `{type:'inputNumber'}` | `number` / DECIMAL(18,4) |
| `rate` | `{type:'rate'}` | `rate` / DECIMAL(6,2) |
| `slider` | `{type:'slider'}`（禁 `range`） | `slider` / DECIMAL(18,4) |
| `colorPicker` | `{type:'colorPicker'}` | `colorPicker` / VARCHAR(32) |
| `date` | `{type:'datePicker', props:{type:'date', valueFormat:'YYYY-MM-DD'}}` | `date` / DATE |
| `datetime` | `{type:'datePicker', props:{type:'datetime', format/valueFormat:'YYYY-MM-DD HH:mm:ss'}}` | `datetime` / DATETIME |
| `dateRange` | `{type:'datePicker', props:{type:'daterange', valueFormat:'YYYY-MM-DD'}}` | `dateRange` / JSON（`['YYYY-MM-DD','YYYY-MM-DD']`） |
| `time` | `{type:'timePicker', props:{format/valueFormat:'HH:mm:ss'}}` | `time` / TIME |
| `timeRange` | `{type:'timePicker', props:{isRange:true, format/valueFormat:'HH:mm:ss'}}` | `timeRange` / JSON |
| `radio` / `checkbox` / `select` | `{type:'radio'/'checkbox'/'select', options:[...]}` | `radio` VARCHAR(64) / `checkbox` JSON / `select` VARCHAR(64) |
| `multiSelect` | `{type:'select', props:{multiple:true}}` | `multiSelect` / JSON |
| `cascader` | `{type:'cascader', props:{options:[...]}}` | `cascader` / JSON |
| `upload` | `{type:'upload', props:{action:'/api/files/upload', ...}}` + 运行时适配 | `upload` / JSON（`{id,name,url}[]`） |
| `transfer` | `{type:'elTransfer', props:{data:[{key,label}]}}` | `transfer` / JSON |
| `tree` | `{type:'tree', props:{data:[...树], nodeKey:'value', props:{label:'label'}}}` | `tree` / JSON |
| `treeSelect` | `{type:'elTreeSelect', props:{data:[...树], nodeKey:'value'}}` | `treeSelect` / VARCHAR(64) |
| `richText` | `{type:'fcEditor'}` | `richText` / MEDIUMTEXT |
| `signaturePad` | `{type:'signaturePad'}` | `signaturePad` / MEDIUMTEXT |
| `switch` | `{type:'switch', props:{activeValue:true, inactiveValue:false}}` | `switch` / TINYINT(1) |
| `userSelect` / `deptSelect` | `{type:'lcUserSelect'/'lcDeptSelect', props:{...}}` | BIGINT |
| `userPicker` / `deptPicker` | `{type:'lcUserPicker'/'lcDeptPicker', props:{multiple, carryOver?}}` | BIGINT（多选 JSON） |
| `rolePicker` | `{type:'lcRolePicker', props:{multiple:true, carryOver?}}` | JSON |
| `relation` | `{type:'lcRelation', props:{targetFormId}}` | BIGINT |
| `serial` | `{type:'lcSerial', props:{serialPrefix}}` | VARCHAR(64) |
| `hidden` | `{type:'lcHidden'}` | VARCHAR(255) |
| `subform` | `{type:'group', field, props:{rule:[子字段规则]}}` | `subform` / JSON |
| `mention` / `segmented` / `city` / `tdtMap` / `autoId` | `{type:'lcMention'/'lcSegmented'/'lcCity'/'lcTdtMap'/'lcId'}` | 同 v2（VARCHAR(255)/VARCHAR(64)/JSON/JSON/VARCHAR(64)） |
| `dataTable` / `vxeTable` | `{type:'lcDataTable'/'lcVxeDataTable', props:{tableConfig}}` | JSON |
| `dataSelect` | `{type:'lcDataSelect', props:{multiple, options}}` | VARCHAR(64)（多选 JSON） |
| `tableForm` / `tableFormPro` | `{type:'tableForm', props:{min, max, addable, deletable, showIndex, filterEmptyColumn, copyable?}, columns:[...]}` | `tableForm` / JSON |
| `nestedTableForm` / `nestedSubTableForm` / `infiniteTableForm` | `{type:'lcNestedTableForm'/'lcNestedSubTableForm'/'lcInfiniteTableForm', props:{subFields, rowConfig, nestedSubFields?}}` | JSON |
| 布局 `group`（分组） | `{type:'subForm', title, props:{rule:[...]}}` | 不建列 |
| 布局 `elCard` 来源的 `group` | `{type:'elCard', props:{header}}`（按需） | 不建列 |
| 布局 `grid` | `{type:'fcRow', props:{...}, children:[{type:'col', props:{span}, children}]}` | 不建列 |
| 布局 `tabs` | `{type:'elTabs', children:[{type:'elTabPane', props:{label}, children}]}` | 不建列 |
| 布局 `collapse` | `{type:'elCollapse', children:[{type:'elCollapseItem', props:{title}, children}]}` | 不建列 |
| 布局 `table` | `{type:'fcTable', props:{rule:{row, col}}, children:[{..., slot:'r:c'}]}` | 不建列 |
| 布局 `space` | `{type:'div', native:true, _fc_drag_tag:'space', style:{height:'Npx'}}`（由 `space` 规则生成） | 不建列 |
| 布局 `flex`/`flex2`/`cell`/`inlineForm` | `{type:'lcFlex'/'lcFlex2'/'lcCell'/'lcInlineForm', props:{...}, children}` | 不建列 |
| 布局 `steps`/`dialog`/`drawer`/`value` | `{type:'lcStepForm'/'lcDialog'/'lcDrawer'/'lcValue', ...}` | 不建列 |
| 布局 `auxButton` / `auxButtonGroup` | `{type:'elButton'/'elButtonGroup', children:[...]}` | 不建列 |
| 布局 `text`/`title`/`divider`/`alert`/`html`/`tag`/`image` | 官方 `text`/`fcTitle`/`elDivider`/`elAlert`/`html`/`elTag`/`elImage` 规则 | 不建列 |
| 布局 `approvalRecord` | `{type:'lcApprovalRecord', props:{title}}` | 不建列 |
| 布局 `button` | `{type:'lcButton', props:{buttonId?, label, icon, buttonStyle, position, events?}}`（旧目录引用迁为内联自定义按钮，见 #62） | 不建列 |
| 布局 `chart` / `mermaid` | `{type:'lc<ChartType>Chart'/'lc<MermaidType>', ...}` | 不建列 |
| 布局展示节点（`statistic`/`link`/…/`chineseAmount`/`duration`） | `{type:'lcStatistic'/'lcLink'/…/'lcChineseAmount'/'lcDuration', ...}` | 不建列 |

---

## 2. 逐项审计

> 读表说明：「齐全/可用/好用」三档取值见 0.1；缺口列括号内为审计维度（属性/校验/样式/事件/联动/公式/读写/映射/交互）与归属票；未特别说明的样式、联动（`control`）、公式（`computed`）、事件（`change` 等）横切缺口见第 4 节，行内只列组件特有项。

### 2.1 原子组件（24 项）

分组结论：24 项全部采用官方原生（官方 designer `main` 菜单的基础字段），v2 的 `lcDateTime`/`lcMultiSelect` 包装退役，`fcEditor`/`signaturePad` 由自研简化实现换为官方实现，`upload` 采用官方组件 + LingCraft 值/文件域适配。主要缺口集中在 v2 未暴露的原生属性（由 #58 原生属性面板直接补齐）、校验白名单（#57）、与旧列类型冲突的原生属性限制（#57/#62），以及 #59 的注册/适配。

| v2 调色板项（标识；v2 字段） | 归属 → v3 规则（旧→新映射） | 齐全 | 可用 | 好用 | 缺口与修复项（维度 → 票） |
| --- | --- | --- | --- | --- | --- |
| 输入框 `input`（`input`） | 原生 `input` | 部分 | 是 | 好 | 属性：原生 `disabled/readonly/maxlength/clearable` 面板直接补齐（v2 只能自定义 props 文本）→ #58；校验：补官方 `string/url/email` 与 `pattern` 并让写入按同一规则执行（v2 仅长度/正则）→ #57/#62；属性：`props.type` 非 `text` 时服务端 400/前端隐藏（保证派生 `input` 与 VARCHAR 列）→ #57/#62 |
| 多行文本 `textarea`（`textarea`） | 原生 `textarea` | 是 | 是 | 好 | 原生 `rows/autosize/showWordLimit/maxlength/placeholder` 属性补齐（#58）；旧规则 `input+props.type=textarea` 兼容转换（映射 → #57） |
| 密码框 `password`（`password`） | 原生 `password`（产物 `input`+`props.type='password'`，`_fc_drag_tag='password'`） | 部分 | 是 | 好 | 映射：派生 `password` 需识别 `input`+`props.type='password'` 或 `_fc_drag_tag`（#57）；属性补齐（#58）；读写：记录/视图/导出脱敏未做，记已知取舍（#62，5.6） |
| 数字 `inputNumber`（`number`） | 原生 `inputNumber` | 部分 | 是 | 好 | 读写：v2 列 DECIMAL(18,4)，原生 `precision>4`/高精度值会截断——服务端按 4 位小数校验或提示，`precision` 上限提示（#57/#62）；属性 `min/max/step/controls/placeholder` 面板补齐（#58） |
| 评分 `rate`（`rate`） | 原生 `rate` | 是 | 是 | 好 | 属性：`max/allowHalf/showScore/textColor` 等面板直接补齐（#58）；读写：DECIMAL(6,2) 支持半星（#57 派生校验一致即可） |
| 滑块 `slider`（`slider`） | 原生 `slider`（禁 `range`） | 部分 | 是 | 好 | 属性：`range=true` 产出数组与 DECIMAL 列冲突——首版隐藏/服务端 400（记已知取舍 #57/#62）；其余 `min/max/step/showInput/showStops` 属性面板补齐（#58） |
| 颜色选择 `colorPicker`（`colorPicker`） | 原生 `colorPicker` | 部分 | 是 | 好 | 读写：v2 仅 `#RRGGBB`，原生 `showAlpha/colorFormat` 可能产出 `rgba()`/8 位 hex——放宽服务端校验与条件运算符（VARCHAR(32) 可容纳）或隐藏 `showAlpha`（#57/#62，建议放宽）；属性面板补齐（#58） |
| 日期 `datePicker`（`date`） | 原生 `datePicker`（固定 `props.type='date'`、`valueFormat='YYYY-MM-DD'`） | 是 | 是 | 好 | 属性：`editable/clearable/disabled` 等面板补齐（#58）；映射：固定 `valueFormat` 保持 DATE 列与旧记录/筛选（#57/#58） |
| 日期时间 `lcDateTime`（`datetime`） | 原生 `datePicker`（`props.type='datetime'`，`format/valueFormat='YYYY-MM-DD HH:mm:ss'`）；退役 `lcDateTime` | 部分 | 是 | 好 | 映射：旧 `datetime`→`datePicker(datetime)`，`valueFormat` 由默认规则/转换器固定（#57/#58）；`lcDateTime` 拖拽包装退役并兼容旧规则识别（#58/#62） |
| 时间 `timePicker`（`time`） | 原生 `timePicker`（固定 `format/valueFormat='HH:mm:ss'`） | 是 | 是 | 好 | 映射：固定格式保持 TIME 列（#57/#58）；属性 `arrowControl/clearable/disabled` 面板补齐（#58） |
| 日期区间 `dateRange`（`dateRange`） | 官方 `dateRange` 规则（产物 `datePicker`+`props.type`） | 部分 | 是 | 好 | 属性：官方默认 `props.type='datetimerange'`，与旧值 `['YYYY-MM-DD','YYYY-MM-DD']` 不符——默认规则/转换器固定为 `daterange`+`valueFormat='YYYY-MM-DD'`（#57/#58）；校验：起止顺序校验保留（服务端 + 前端 validator，#59/#62） |
| 时间区间 `timeRange`（`timeRange`） | 官方 `timeRange` 规则（产物 `timePicker`+`isRange:true`，`format/valueFormat='HH:mm:ss'`） | 是 | 是 | 好 | 映射：旧值 `['HH:mm:ss','HH:mm:ss']` 一致（#57）；校验：起止顺序校验保留（#59/#62） |
| 单选 `radio`（`radio`） | 原生 `radio`（`options` 一级） | 部分 | 是 | 好 | 属性：`input(按钮样式)/type/textColor/fill` 面板补齐（#58）；校验：官方 `options` 支持树形，服务端仅接受一级扁平（多级 400）（#57/#62）；读写：值必须命中 `options`（沿用） |
| 多选 `checkbox`（`checkbox`） | 原生 `checkbox`（`options` 一级） | 部分 | 是 | 好 | 属性：`min/max` 选择数量校验需服务端按 `options` 校验数组（#57/#62）；选项层级限制同 radio（#57/#62）；面板补齐（#58） |
| 下拉单选 `select`（`select`） | 原生 `select` | 部分 | 是 | 好 | 属性：`filterable/clearable/placeholder/collapseTags` 等面板补齐（#58）；属性：`remote/allowCreate` 动态选项与「值必须在 options 内」的服务端校验冲突——首版隐藏/400（5.6，#57/#62） |
| 下拉多选 `lcMultiSelect`（`multiSelect`） | 原生 `select`（`props.multiple=true`）；退役 `lcMultiSelect` | 部分 | 是 | 好 | 映射：旧 `multiSelect`→`select(multiple)`，JSON 数组值/列不变（#57）；属性：`multipleLimit/collapseTags` 透传并服务端校验数组（#57/#58）；`lcMultiSelect` 包装退役（#62） |
| 级联选择 `cascader`（`cascader`） | 原生 `cascader` | 部分 | 是 | 好 | 属性：v2 仅扁平 `options`，原生支持树形 `options`（`children`）与 `props` 映射——升级为树形（旧扁平仍合法）（#57/#62）；读写：服务端选项校验需按树路径校验（值存在且层级合法）（#57）；面板补齐（#58） |
| 上传 `upload`（`upload`） | 原生 `upload`（fc-upload）+ LingCraft 适配层 | 部分 | 部分 | 中 | 读写：官方值为 URL 字符串数组，旧值为 `{id,name,url}[]`——#59 提供适配组件（`action='/api/files/upload'`、`source=business`、认证头、响应→`{id,name,url}`、删除/回显映射）并在保存前规范化；服务端继续接受字符串/ID/对象并规范化为 `{id,name,url}[]`（#57/#59/#62）；属性：`listType/accept/limit/beforeUpload` 面板补齐（#58）；扩展名/大小/20 文件上限沿用服务端（#62） |
| 穿梭框 `elTransfer`（`transfer`） | 原生 `elTransfer` | 部分 | 是 | 好 | 映射：旧扁平 `options`→`props.data:[{key,label}]`，值 JSON 键数组不变；固定 valueKey 语义并由服务端按选项校验（#57/#59）；属性 `filterable/titles/buttonTexts/targetOrder` 面板补齐（#58） |
| 树形控件 `tree`（`tree`） | 原生 `tree`（fc-tree） | 部分 | 是 | 好 | 映射：旧扁平 `options`→`props.data` 树（`nodeKey='value'`、`props.label='label'`），旧单层 options 转单层树，选中值 JSON 键数组不变（#57/#59/#62）；属性 `showCheckbox/checkStrictly/defaultExpandAll` 等面板补齐（#58）；校验：服务端按树节点白名单校验（#57） |
| 树选择 `elTreeSelect`（`treeSelect`） | 原生 `elTreeSelect`（限单选） | 部分 | 是 | 好 | 映射：options→`props.data` 树、`nodeKey='value'`（#57/#59/#62）；属性：`multiple=true` 产出数组与 VARCHAR(64) 列冲突——首版隐藏/400，多选改用 `select multiple`/`tree`（5.6，#57/#62）；面板补齐（#58） |
| 富文本 `fcEditor`（`richText`） | 原生 `fcEditor`（wangEditor v4） | 部分 | 部分 | 好 | 映射：旧 `richText`→`fcEditor`，HTML 值/MEDIUMTEXT 不变（#57）；注册：运行时注册 `@form-create/component-wangeditor`（#59）；安全：回显 DOMPurify 白名单需覆盖 wangEditor 输出（表格/图片/链接），编辑器内图片上传首版禁用或接文件域（#62）；交互：替换 v2 简易编辑器后体验提升 |
| 手写签名 `signaturePad`（`signaturePad`） | 原生 `signaturePad`（designer SignaturePad，PNG data URL） | 是 | 部分 | 好 | 映射：PNG data URL/MEDIUMTEXT 与旧值一致（#57）；注册：运行时注册 designer 的 SignaturePad（含 `signature_pad` 依赖，深层导入或薄封装，#59）；属性 `tip/padTitle/penColor/disabled/beforeRemove` 面板补齐（#58）；校验：必填按非空字符串（#57 一致） |
| 开关 `switch`（`switch`） | 原生 `switch`（固定布尔值） | 部分 | 是 | 好 | 属性：`activeValue/inactiveValue` 改为字符串会破坏 TINYINT 布尔列——隐藏并服务端 400；`activeText/inactiveText` 保留（#57/#62，5.6）；面板补齐（#58） |

### 2.2 组合组件（11 项）

分组结论：与官方重叠的 7 项（分组、分栏、标签页、卡片、折叠面板、表格布局、间距）统一官方原生并退役 v2 布局节点；Pro 布局族 4 项（`lcFlex`/`lcFlex2`/`lcCell`/`lcInlineForm`）官方开源缺失，保留自定义容器，仅需注册进原生设计器/运行时并补属性面板。注意官方 `subForm`=分组、`group`=子表单，命名与 v2 相反（见 0.3）。

| v2 调色板项（标识；v2 节点） | 归属 → v3 规则（旧→新映射） | 齐全 | 可用 | 好用 | 缺口与修复项（维度 → 票） |
| --- | --- | --- | --- | --- | --- |
| 分组 `lcGroup`（`group` 节点） | 原生 `subForm`（分组，官方 `props.rule` 存子节点） | 部分 | 是 | 好 | 映射：旧 `group{title,children}`→`subForm{title, props:{rule:children}}`（#57）；命名：与子表单 `group` 区分（#57/#58）；交互：分组标题/禁用由官方属性面板提供（#58） |
| 分栏 `fcRow`（`grid` 节点，含模板 col3/col4） | 原生 `fcRow`+`col`（逐列 span/offset/push/pull/gutter/响应式） | 部分 | 是 | 好 | 映射：`grid{cols,cells}`→`fcRow`+N 个 `col`（span=24/N），旧 `cols` 1-6 保序（#57）；布局：旧列宽不再等分后可按列配置 span，能力提升（#58）；校验：嵌套字段引用/重复校验保留（#57） |
| 标签页 `elTabs`（`tabs` 节点） | 原生 `elTabs`+`elTabPane` | 部分 | 是 | 好 | 映射：`tabs[i]`→`elTabPane{props:{label},children}`（#57）；读写：需验证非激活页签字段仍挂载、参与校验与提交（原生 `elTabPane` 保持渲染或强制非 lazy，#59/#62） |
| 卡片 `elCard`（`group` 节点带标题） | 原生 `elCard`（`props.header`/`shadow`） | 部分 | 是 | 好 | 映射：旧 `group` 来源无法区分分组/卡片——默认转 `subForm`，用户可改拖 `elCard`；或用旧标题/`elCard` 拖拽痕迹判定（#57）；属性面板补齐（#58） |
| 折叠面板 `elCollapse`（`collapse` 节点） | 原生 `elCollapse`+`elCollapseItem` | 部分 | 是 | 好 | 映射：`items[i]`→`elCollapseItem{props:{title},children}`（#57）；读写：验证收起面板内字段仍挂载并参与校验/提交（必要时强制渲染，#59/#62）；属性 `accordion` 面板补齐（#58） |
| 表格布局 `lcTable`（`table` 节点） | 原生 `fcTable`（支持 colspan/rowspan/border） | 部分 | 是 | 好 | 映射：`{cols,cells}`→`fcTable{props:{rule:{row,col}},children:[{slot:'r:c'}]}`，旧格子 children 保序填入（#57）；能力：获得合并单元格（原生表格编辑弹窗）；交互：v2 简单网格不再保留（#62） |
| 间距 `space`（`space` 节点） | 原生 `space` 规则（产物 `type:'div',native:true,_fc_drag_tag:'space'`） | 是 | 是 | 好 | 映射：旧 `space{size}`→`div` 原生规则 `style.height='Npx'`；派生时按 `_fc_drag_tag='space'` 识别为布局节点（#57）；面板直接可改 height（#58） |
| 弹性布局 `lcFlex`（`flex` 节点） | 保留自定义 `lcFlex`（children 沿用） | 是 | 是 | 好 | 注册：`FcDesigner.addDragRule` + `formCreate.component('lcFlex', ...)`（#58/#59）；属性：沿用 v2 面板 `direction/justify/align/wrap/gap`（#62）；运行时容器需按 form-create 子规则槽渲染 children（#59） |
| 等分弹性布局 `lcFlex2`（`flex2` 节点） | 保留自定义 `lcFlex2` | 是 | 是 | 好 | 同 lcFlex；旧 `{cols,gap,children}` 不变（#57 原样保留在 rule.props）（#58/#59/#62） |
| 布局单元 `lcCell`（`cell` 节点） | 保留自定义 `lcCell`（24 栅格占比） | 是 | 是 | 好 | 同 lcFlex；旧 `{span,children}` 不变；可用 `col` 表达的场景建议引导但不强制（#62） |
| 行内表单 `lcInlineForm`（`inlineForm` 节点） | 保留自定义 `lcInlineForm` | 是 | 是 | 好 | 同 lcFlex；旧 `{gap,children}` 不变（#58/#59/#62） |

### 2.3 业务组件（11 项）

分组结论：除「子表单」采用官方原生 `group` 外，其余 10 项为 LingCraft 业务组件，全部保留自定义并注册进原生设计器/运行时（`rule.type = lcXxx`）。现有业务能力（用户/部门树形选择、弹窗选择器+带出字段、关联表单、流水号、隐藏域、审批记录、按钮、子表单）均可用；主要缺口是 v2 中多数业务组件的属性面板为空、带出字段/子表单列配置等自研面板需接入原生设计器右侧（#58/#62），以及运行时改为 form-create 后值绑定/带出写入/只读与记录上下文的适配（#59）。

| v2 调色板项（标识；v2 字段） | 归属 → v3 规则（旧→新映射） | 齐全 | 可用 | 好用 | 缺口与修复项（维度 → 票） |
| --- | --- | --- | --- | --- | --- |
| 用户选择 `lcUserSelect`（`userSelect`，BIGINT） | 保留自定义 `lcUserSelect`（`type:'lcUserSelect'`） | 是 | 是 | 中 | 属性：v2 拖拽属性面板为空，补 `placeholder/clearable` 等面板（#58/#62）；交互：运行时保持按部门分组的树形选择（`/api/form-options/users` 的 `userTree`）并接入 form-create 值绑定/禁用/必填（#59）；读写/映射：BIGINT 值、派生显示 `<列名>Name` 不变（#57） |
| 部门选择 `lcDeptSelect`（`deptSelect`，BIGINT） | 保留自定义 `lcDeptSelect` | 是 | 是 | 中 | 同 userSelect；部门树来自 `/api/form-options/depts`，派生显示 `<列名>Name`（#57/#59/#62） |
| 用户选择器 `lcUserPicker`（`userPicker`，单选 BIGINT / 多选 JSON） | 保留自定义 `lcUserPicker` | 部分 | 是 | 好 | 属性：`multiple` 面板 + 「带出字段」映射面板（v2 自研右侧面板，迁入原生设计器 LingCraft 配置区或自定义属性面板）（#58/#62）；读写/联动：带出字段写入目标字段（多选逗号分隔）、触发联动/公式重算需走 form-create `api`（#59）；校验：carryOver 白名单/目标字段类型不变（#57）；派生显示 `<列名>Name/Names` 不变（#57） |
| 部门选择器 `lcDeptPicker`（`deptPicker`，单选 BIGINT / 多选 JSON） | 保留自定义 `lcDeptPicker` | 部分 | 是 | 好 | 同 userPicker；源字段白名单 `dept`（`name/parent/leader/sort`）与目标校验不变（#57/#59/#62） |
| 角色选择器 `lcRolePicker`（`rolePicker`，固定多选 JSON） | 保留自定义 `lcRolePicker` | 部分 | 是 | 好 | 同 userPicker；固定 `multiple=true`、`<列名>Names` 显示不变；源字段 `role`（`name/remark`）（#57/#59/#62） |
| 关联表单 `lcRelation`（`relation`，BIGINT） | 保留自定义 `lcRelation` | 部分 | 是 | 好 | 属性：目标表单下拉（`/api/forms` 动态候选项）面板迁入原生设计器（#58/#62）；交互：目标表单记录搜索/选择/回显，接入 form-create 值绑定与必填/禁用（#59）；读写/映射：BIGINT 记录 ID、派生显示 `<列名>Title`、视图自动 JOIN 关系字段保持兼容（#57） |
| 流水号 `lcSerial`（`serial`，VARCHAR(64)） | 保留自定义 `lcSerial` | 是 | 是 | 好 | 属性：`serialPrefix` 面板刷新（前缀 ≤32）（#58/#62）；读写：新增记录由后端 `SerialService` 生成唯一号并只读展示、编辑回显记录值；不支持默认值/公式/公式覆盖（#57 维持）；运行时只读与 form-create 禁用联动（#59） |
| 隐藏域 `lcHidden`（`hidden`，VARCHAR(255)） | 保留自定义 `lcHidden` | 是 | 是 | 好 | 映射：`type:'lcHidden'`（与 v2 字段 `hidden`（停用）标记是两个概念，文档与代码均需区分，#57/#62）；属性：默认值/带出目标；渲染：不渲染、不参与必填（服务端忽略 required）（#57）；运行时随表单提交并作为带出目标（#59）；原生 `hidden` 无设计器菜单、语义不同，不替换（#62） |
| 子表单 `lcSubform`（`subform`，JSON 行数组） | **原生 `group`**（官方「子表单」，子字段在 `props.rule`）；退役 `lcSubform` 包装与 `subform` 自定字段结构 | 部分 | 是 | 好 | 映射：旧 `subform{subFields}`→`{type:'group', field, props:{rule:[子字段规则]}}`，行值对象数组（键=子字段名）不变（#57）；校验：服务端仍只允许 ADR-0008 白名单 10 种标量/选项子字段（不得嵌套子表单/表格表单，非法 400），设计器 `denyDrag` 禁止嵌套（#57/#58/#62）；交互：保留 v2「子表单配置」面板（标签/列名/类型/必填/选项）生成子规则，`group` 的 min/max/disabled 走官方属性（#58/#62）；运行时按 form-create 容器规则渲染行增删与逐行校验（#59） |
| 审批记录 `lcApprovalRecord`（无字段，布局节点） | 保留自定义 `lcApprovalRecord`（不建列） | 是 | 是 | 好 | 映射/属性：旧 `{type:'approvalRecord', title}`→`{type:'lcApprovalRecord', props:{title}}`（#57）；注册：运行时需当前记录 ID 与流程详情接口（`/api/flows/records/:formId/:recordId/detail`），随提交/撤回刷新（#59）；设计器属性面板（标题）迁入原生（#58/#62）；只读、不入保存入参（#57） |
| 按钮 `lcButton`（`button` 布局节点，无字段） | 保留自定义 `lcButton`（业务按钮组件） | 部分 | 部分 | 中 | 模型：v2 引用全局按钮目录 `buttonId`（`sys_button`）；v3 已移除按钮管理应用（#47/#48），改为「标准按钮固定动作 + 内联自定义按钮（#61 共享事件配置弹窗）」；属性：`buttonId` 选择器改为/补充内联自定义按钮配置（名称/图标/位置/样式/`click` 事件，`$inject={api,ctx}`）（#58/#62）；权限：按所属菜单按钮键授权（#62）；迁移：旧标准按钮引用→内置动作按钮，旧自定义按钮定义 script→包装为 `click` 事件保留 `api/ctx` 注入（#62，服务端兼容 #57）；运行时执行标准动作/脚本/节点 `click` 事件（#59） |

### 2.4 高级表单（12 项）

分组结论：`tableForm`/`tableFormPro` 与官方开源 `tableForm` 重叠——基础表格表单采用官方原生 `tableForm`+`tableFormColumn`（退役 v2 自定 schema），`tableFormPro` 映射为原生 `tableForm` + LingCraft 扩展（`max` 走原生 `props.max`，行复制 `copyable` 为 LingCraft 薄增强或记取舍）；其余 10 项（`mention/segmented/city/tdtMap/autoId/value/stepForm/nestedTableForm/nestedSubTableForm/infiniteTableForm`）官方开源无对应规则，保留自定义并注册进原生设计器/运行时。

| v2 调色板项（标识；v2 字段） | 归属 → v3 规则（旧→新映射） | 齐全 | 可用 | 好用 | 缺口与修复项（维度 → 票） |
| --- | --- | --- | --- | --- | --- |
| 提及输入 `lcMention`（`mention`，VARCHAR(255)） | 保留自定义 `lcMention` | 是 | 是 | 好 | 注册：原生设计器拖拽规则 + 运行时自定义组件（v2 运行时已用 Element Plus `el-mention`，#59）；属性：`options`（@ 候选）与 `props.prefix` 配置面板迁入原生（#58/#62）；读写：字符串值/normalize 校验不变（#57） |
| 分段选择 `lcSegmented`（`segmented`，VARCHAR(64)） | 保留自定义 `lcSegmented` | 是 | 是 | 好 | 注册（#59）；属性：沿用 `options` 必填面板（#58/#62）；读写：值命中 options、VARCHAR(64) 不变（#57） |
| 省市区选择 `lcCity`（`city`，JSON 代码数组） | 保留自定义 `lcCity` | 是 | 是 | 好 | 注册（#59）；属性：沿用 v2 面板；读写：1-3 级 6 位行政区划代码数组、`china-area-data` 静态数据不变（#57）；只读展示节点 `lcValue` 联动仍取名称（#59） |
| 天地图选点 `lcTdtMap`（`tdtMap`，JSON `{lng,lat,address?}`） | 保留自定义 `lcTdtMap` | 部分 | 部分 | 中 | 读写：值格式与范围校验不变（#57）；注册：自定义组件接入 form-create（#59）；实测：有 Key 选点路径 v2 未纳入自动化——#62 补 E2E（或明确记已知取舍：未配置 Key 显示禁用占位）；属性面板（提示/高度）迁入原生（#58） |
| 编号生成 `lcId`（`autoId`，VARCHAR(64)） | 保留自定义 `lcId` | 是 | 是 | 好 | 注册（#59）；属性：`serialPrefix` 面板（≤32）；读写：新增记录自动生成唯一编号并只读展示、编辑回显；不支持默认值/公式（#57 维持） |
| 展示值 `lcValue`（`value` 布局节点，不建列） | 保留自定义 `lcValue` | 部分 | 是 | 好 | 映射：旧 `{type:'value', label, target}`→`{type:'lcValue', props:{label, target}}`（#57）；公式/实时刷新：目标字段值变化时响应更新（form-create 值变化监听，#59）；已知取舍：不嵌入任意宿主组件/公式（v2 口径保留，#62）；配置面板（目标字段下拉，需存在性校验）（#58/#62） |
| 分步表单 `lcStepForm`（`steps` 节点，1-10 步；`lcStep` 步骤容器） | 保留自定义 `lcStepForm` + 步骤子容器 `lcStep` | 部分 | 是 | 好 | 注册：自定义容器规则 + 嵌套步骤容器（designer `inside` 规则）与运行时自定义容器（#58/#59）；交互/校验：「下一步」校验当前步字段、「上一步」保留输入、最后一步走保存/提交——form-create 下需对当前步字段校验并保证非当前步字段不被卸载或校验策略一致（#59/#62）；配置面板：步骤标题/增删步骤（#62） |
| 表格表单 `lcTableForm`（`tableForm`，JSON 行数组） | **原生 `tableForm`**+`tableFormColumn`；退役 v2 自定 `subFields`/`rowConfig` schema | 部分 | 是 | 好 | 映射：旧 `tableForm{subFields,rowConfig}`→`{type:'tableForm', field, props:{min:minRows, max:maxRows??undefined, addable:true, deletable:true, showIndex:showRowNumber, filterEmptyColumn:true}, columns:[{label, required, align, style, rule:[子字段规则]}]}`，行值对象数组（键=子字段名）不变（#57）；校验：列子规则仍限子字段白名单（标量/选项类 10 种；不允许嵌套子表单/表格表单），服务端从 `props.columns[].rule` 派生 `subFields` 并沿用逐行校验（#57/#62）；交互：官方表格表单的列编辑弹窗（`tableFormColumn`）替代 v2 面板，体验更好（#58）；运行时行增删/校验/过滤空列/required（#59） |
| 高级表格表单 `lcTableFormPro`（`tableFormPro`，JSON 行数组） | **原生 `tableForm`** + LingCraft 扩展（`max`→原生 `props.max`；行复制 `copyable` 为扩展或取舍） | 部分 | 是 | 好 | 映射：旧 `tableFormPro`→原生 `tableForm`（`rowConfig.maxRows`→`props.max`；`copyable`→`props.copyable` 扩展或记 5.6 取舍）（#57）；交互：行复制按钮由 #59 运行时薄增强（或明确不做并提示）；其余同 `tableForm`（#58/#62） |
| 嵌套表格表单 `lcNestedTableForm`（`nestedTableForm`，JSON 行数组含 `nestedRows`） | 保留自定义 `lcNestedTableForm` | 是 | 是 | 中 | 注册（#58/#59）；映射：旧 `{subFields,rowConfig,nestedSubFields}` 放 `props`，行值 JSON 不变（#57）；校验：单层嵌套、嵌套列至少 1 列、`nestedRows` 保留名等不变（#57）；交互：v2 右侧「子表单/表格表单配置」面板（主列+嵌套列）迁入原生设计器配置区（#58/#62）；运行时自定义组件重写为 form-create 组件并保持逐行校验（#59） |
| 嵌套子表表单 `lcNestedSubTableForm`（`nestedSubTableForm`，JSON 行数组） | 保留自定义 `lcNestedSubTableForm` | 是 | 是 | 中 | 同 `lcNestedTableForm`；主表行卡片内嵌嵌套子表，交互差异保留（#59/#62） |
| 无限行表格表单 `lcInfiniteTableForm`（`infiniteTableForm`，JSON 行数组） | 保留自定义 `lcInfiniteTableForm` | 是 | 是 | 中 | 同 `lcNestedTableForm` 的注册/配置项（无嵌套列）；读写：编辑最后一行自动追加空行、保存前去末尾空白追加行（#59 保持该行为）；配置面板（#62） |

### 2.5 数据/表格（3 项）

分组结论：官方开源 3.6.0 无对应组件，3 项均为 Pro 复刻自定 schema（`tableConfig` 等），保留自定义并注册进原生设计器/运行时；配置面板沿用 v2 的 JSON 文本配置（可评审是否增强为表格化配置）。`vxeTable` 未深度双主题为 v2 已知取舍。

| v2 调色板项（标识；v2 字段） | 归属 → v3 规则（旧→新映射） | 齐全 | 可用 | 好用 | 缺口与修复项（维度 → 票） |
| --- | --- | --- | --- | --- | --- |
| 数据表格 `lcDataTable`（`dataTable`，JSON 选中行键数组） | 保留自定义 `lcDataTable` | 部分 | 是 | 好 | 注册（#58/#59）；映射：`{type:'lcDataTable', props:{tableConfig}}`（由旧 `tableConfig` 原样迁移；兼容旧 rule 的 `tableColumns`/`tableRows`/`fetchUrl`/`pageSize`/`selectable`/`rowKey`/`tree` 平铺 props → 规范化为 `tableConfig`，#57）；读写：`/api/` fetchUrl 走统一认证客户端、500 行/5 层/列数上限不变（#57）；交互：值仅选中行行键数组（不存整表数据），保持 v2 语义（#59） |
| VXE 数据表格 `lcVxeDataTable`（`vxeTable`，JSON） | 保留自定义 `lcVxeDataTable` | 部分 | 是 | 中 | 同 `lcDataTable`；已知取舍：沿用 vxe 默认样式，未做双主题深度皮肤（#62 可增强或记 5.6）；依赖 `vxe-table`/`vxe-pc-ui` 已挂载（#59 注册时确认） |
| 弹窗选择 `lcDataSelect`（`dataSelect`，单选 VARCHAR(64) / 多选 JSON） | 保留自定义 `lcDataSelect` | 部分 | 是 | 好 | 注册（#59）；属性：沿用 `options`+`multiple` 面板（选项来自字段 `options`：值键=value、显示键=label；不直接查子表单/业务数据源——v2 已知取舍保留，#62）；读写：单选/多选列类型与「值命中 options」校验不变（#57）；交互：弹窗搜索/单选多选/回显/清除保持在 form-create 组件内（#59） |

### 2.6 图表（10 项）与 Mermaid 图表（9 项）

分组结论：19 项全部为 LingCraft 自定义展示类节点（不建业务列、不入记录入参，`rule.props` 保存 v2 节点字段，服务端校验沿用 `chart.ts`/`mermaid.ts`）。官方开源设计器无此分组，全部保留自定义并注册拖拽规则与运行时组件。已知取舍：表单内 ECharts 数据源为静态 JSON（表单聚合仅在看板侧）；Mermaid 固定 `securityLevel:'strict'`、动态加载、非法源码错误态。

| v2 调色板项（标识；v2 节点） | 归属 → v3 规则（旧→新映射） | 齐全 | 可用 | 好用 | 缺口与修复项（维度 → 票） |
| --- | --- | --- | --- | --- | --- |
| 折线图 `lcLineChart`（`chart` chartType=line） | 保留自定义 `lcLineChart` | 部分 | 是 | 好 | 注册（#58/#59）；映射：旧 `{type:'chart', chartType:'line', ...}`→`{type:'lcLineChart', props:{title,height,showLegend,showLabel,smooth,doughnut,data}}`（#57）；数据源仅静态 JSON（已知取舍，#62 记录）；配置面板「图表标题/数据 JSON/高度/图例/标签」迁入原生设计器（#58）；主题切换重绘（#59 保持适配器） |
| 面积图 `lcAreaChart`（chartType=area） | 保留自定义 `lcAreaChart` | 部分 | 是 | 好 | 同折线图；`smooth` 开关保留（#57/#58/#59） |
| 柱状图 `lcBarChart`（chartType=bar） | 保留自定义 `lcBarChart` | 部分 | 是 | 好 | 同折线图（`categories/series` 静态 JSON）（#57/#58/#59） |
| 条形图 `lcStripeChart`（chartType=stripe） | 保留自定义 `lcStripeChart` | 部分 | 是 | 好 | 同折线图（横向条形）（#57/#58/#59） |
| 饼图 `lcPieChart`（chartType=pie） | 保留自定义 `lcPieChart` | 部分 | 是 | 好 | 同折线图；`doughnut` 环形开关保留（#57/#58/#59） |
| 漏斗图 `lcFunnelChart`（chartType=funnel） | 保留自定义 `lcFunnelChart` | 部分 | 是 | 好 | 同折线图（`items` 静态 JSON）（#57/#58/#59） |
| 仪表盘 `lcGaugeChart`（chartType=gauge） | 保留自定义 `lcGaugeChart` | 部分 | 是 | 好 | 同折线图（`value/name/max`，`value` 空显示空数据）（#57/#58/#59） |
| 雷达图 `lcRadarChart`（chartType=radar） | 保留自定义 `lcRadarChart` | 部分 | 是 | 好 | 同折线图（`indicators/series`）（#57/#58/#59） |
| 散点图 `lcScatterChart`（chartType=scatter） | 保留自定义 `lcScatterChart` | 部分 | 是 | 好 | 同折线图（`series[].data` 二维点）（#57/#58/#59） |
| 自定义图表 `lcCustomChart`（chartType=custom） | 保留自定义 `lcCustomChart` | 部分 | 是 | 好 | 同折线图；`data.option`（≤20000 字符、禁原型污染键、缺省用主题调色板）校验不变（#57）；配置面板（option JSON 文本域）保留（#58/#62） |
| 流程图 `lcFlowDiagram`（`mermaid` diagramType=flowDiagram） | 保留自定义 `lcFlowDiagram` | 是 | 是 | 好 | 注册（#58/#59）；映射：旧 `{type:'mermaid', diagramType, title, content, config, theme}`→`{type:'lcFlowDiagram', props:{...}}`（#57）；安全与错误态沿用 `mermaid-adapter.ts`（`securityLevel:'strict'`、`suppressErrorRendering`、配置禁覆盖安全级别/主题）（#59/#62）；配置面板（源码/配置 JSON/主题）迁入原生（#58） |
| 时序图 `lcSequenceDiagram` | 保留自定义 `lcSequenceDiagram` | 是 | 是 | 好 | 同流程图（#57/#58/#59） |
| 类图 `lcClassDiagram` | 保留自定义 `lcClassDiagram` | 是 | 是 | 好 | 同流程图（#57/#58/#59） |
| 状态图 `lcStateDiagram` | 保留自定义 `lcStateDiagram` | 是 | 是 | 好 | 同流程图（#57/#58/#59） |
| 象限图 `lcQuadrantDiagram` | 保留自定义 `lcQuadrantDiagram` | 是 | 是 | 好 | 同流程图（#57/#58/#59） |
| 思维导图 `lcMindmapDiagram` | 保留自定义 `lcMindmapDiagram` | 是 | 是 | 好 | 同流程图（#57/#58/#59） |
| 时间线图 `lcTimelineDiagram` | 保留自定义 `lcTimelineDiagram` | 是 | 是 | 好 | 同流程图（#57/#58/#59） |
| 数据包图 `lcPacketDiagram` | 保留自定义 `lcPacketDiagram` | 是 | 是 | 好 | 同流程图（#57/#58/#59） |
| 看板图 `lcKanbanDiagram` | 保留自定义 `lcKanbanDiagram` | 是 | 是 | 好 | 同流程图（#57/#58/#59） |

### 2.7 弹层（2 项）

分组结论：官方开源设计器无弹层容器规则，保留 LingCraft 自定义容器节点；children 字段参与主表单字段元数据、建列、校验与保存（与 v2 一致）。

| v2 调色板项（标识；v2 节点） | 归属 → v3 规则（旧→新映射） | 齐全 | 可用 | 好用 | 缺口与修复项（维度 → 票） |
| --- | --- | --- | --- | --- | --- |
| 弹窗 `lcDialog`（`dialog` 节点，含 children） | 保留自定义 `lcDialog` | 部分 | 是 | 好 | 映射：旧 `{type:'dialog', title, children}`→`{type:'lcDialog', props:{title}, children}`（#57）；注册：自定义容器（#58/#59）；交互/校验：v2 为按钮打开弹窗编辑、字段值随主表单保存——原生运行时下需确保弹窗关闭时 children 字段仍挂载/参与校验与提交，或明确校验策略（#59/#62 补 E2E 必填字段用例）；属性：标题/按钮文案面板（#62） |
| 抽屉 `lcDrawer`（`drawer` 节点，含 children） | 保留自定义 `lcDrawer` | 部分 | 是 | 好 | 同 `lcDialog`，以抽屉呈现（#57/#58/#59/#62） |

### 2.8 辅助组件（9 项）

分组结论：9 项全部对应官方原生规则（`aide` 菜单），直接采用原生并退役 v2 的自研节点（`auxButton`/`auxButtonGroup`/`html`/`image` 等）；缺口集中在事件脚本格式转换（`elButton`/`elButtonGroup`）、HTML 清洗保留（官方 `html` 直出 innerHTML）、原生 `fctitle`/`elButton` 等运行时组件注册与 `elAlert` 危险属性禁用。

| v2 调色板项（标识；v2 节点） | 归属 → v3 规则（旧→新映射） | 齐全 | 可用 | 好用 | 缺口与修复项（维度 → 票） |
| --- | --- | --- | --- | --- | --- |
| 分割线 `elDivider`（`divider` 节点） | 原生 `elDivider`（文案在 `children[0]`，`props.contentPosition`） | 是 | 是 | 好 | 映射：旧 `{content}`→`children:[content]`（#57）；属性面板直接可用（#58） |
| 提示 `elAlert`（`alert` 节点） | 原生 `elAlert`（`props.title/description/type/effect/closable/...`） | 部分 | 是 | 好 | 映射：旧 `{title, description, alertType}`→`props.title/description/type`（`alertType`→`props.type`），`effect` 默认（#57）；安全：禁止 `dangerouslyUseHTMLString`（服务端 400，v2 为纯文本描述）（#57/#62）；属性面板补齐（#58） |
| 文字 `text`（`text` 节点） | 原生 `text` 规则（产物 `type:'div', native:true, _fc_drag_tag:'text'`，文本在 `children[0]`） | 是 | 是 | 好 | 映射：旧 `{content}`→`div` 原生规则 `children:[content]`，派生按 `_fc_drag_tag='text'` 识别（#57）；`≤2000` 字符校验保留（#57） |
| 标题 `fcTitle`（`title` 节点） | 原生 `fcTitle`（designer `FcTitle` 组件，`props.title/size/align`） | 部分 | 部分 | 好 | 映射：旧 `{content, level 2-5}`→`{type:'fcTitle', props:{title:content, size, align}}`（级别映射到 `size`）（#57）；注册：运行时需注册 designer 的 `FcTitle` 组件（#59）；属性面板直接可用（#58） |
| HTML `html`（`html` 节点） | 原生 `html` 规则 + 保留 DOMPurify 清洗 | 部分 | 部分 | 中 | 安全：官方 `html` 为 `native:true` + `innerHTML`/`formCreateChild` 直出，v2 的 DOMPurify 清洗必须保留——#59 在规则渲染前对 `html` 节点内容清洗（设计器预览同样清洗），或改用 LingCraft 自定义 `lcHtml` 薄包装（推荐后者，避免预览/运行时漏清洗）；服务端可同时清洗入库（#57/#59/#62）；映射：旧 `{content}`→html 规则内容（#57） |
| 标签 `elTag`（`tag` 节点） | 原生 `elTag`（文案在 `children[0]`，`props.type/size/effect/...`） | 是 | 是 | 好 | 映射：旧 `{content, tagType}`→`children:[content]`、`props.type=tagType`（#57）；属性面板直接可用（#58） |
| 图片 `elImage`（`image` 节点） | 原生 `elImage`（`props.src`，可另带 `alt/fit/previewSrcList` 等 el-image 属性，`style.width`） | 部分 | 是 | 好 | 映射：旧 `{src, alt, width}`→`{type:'elImage', props:{src, alt}, style:{width}}`（#57）；安全：`src` 白名单（http(s)/站内路径/data:image）在服务端与运行时保留（#57/#62）；`props.src` 面板官方已提供（#58） |
| 普通按钮 `elButton`（`auxButton` 节点） | 原生 `elButton`（文案在 `children[0]`，`props.type=buttonStyle`，`on.click`） | 部分 | 部分 | 好 | 映射：旧 `{label, buttonStyle, events.click}`→`elButton{children:[label], props:{type:buttonStyle}, on:{click:'$FNX:...'}}`（#57）；事件：v2 脚本体→`$FNX:function click($inject){...}`（`$inject` 注入 LingCraft `{api, ctx}`+`self/args`，由 #59 适配层解析执行；保存语法校验 #57）；配置：共享事件配置弹窗（#61）与原生事件表单的取舍见 4.4（#58）；安全：拒绝 `nativeType:'submit'`（避免按钮误触发表单原生提交，#57/#62） |
| 按钮组 `elButtonGroup`（`auxButtonGroup` 节点） | 原生 `elButtonGroup`（children 为若干 `elButton`） | 部分 | 部分 | 好 | 映射：旧 `buttons[]`→`children:[elButton...]`，每个按钮的 `events.click` 转换同 `elButton`（#57/#59）；其余同 `elButton`（#61/#62） |

### 2.9 展示组件（14 项）

分组结论：14 项全部为 LingCraft 自定义展示节点（不建业务列、不入保存入参，`props` 保存 v2 节点字段，服务端校验沿用 `display.ts`；`display` 节点在派生 layout 时保留）。官方开源设计器无此分组，全部保留自定义并注册拖拽规则与运行时组件；配置面板沿用 v2「展示组件属性面板/JSON 配置」并迁入原生设计器右侧（#58/#62）。

| v2 调色板项（标识；v2 节点） | 归属 → v3 规则（旧→新映射） | 齐全 | 可用 | 好用 | 缺口与修复项（维度 → 票） |
| --- | --- | --- | --- | --- | --- |
| 统计数值 `lcStatistic`（`statistic` 节点） | 保留自定义 `lcStatistic` | 是 | 是 | 好 | 注册（#58/#59）；映射：旧节点字段→`props`（value/precision/prefix/suffix，value 绝对值 ≤1e15）（#57）；面板迁入原生（#58） |
| 链接 `lcLink`（`link` 节点） | 保留自定义 `lcLink` | 是 | 是 | 好 | 注册（#58/#59）；安全：`href` 仅 http(s) 或站内绝对路径，外链新窗口 `noopener noreferrer`（#57/#62）；属性面板（#58） |
| 文字提示 `lcTooltip`（`tooltip` 节点） | 保留自定义 `lcTooltip` | 是 | 是 | 好 | 注册（#58/#59）；映射/面板：content/text/placement/effect（#57/#58） |
| 水印 `lcWatermark`（`watermark` 节点） | 保留自定义 `lcWatermark` | 是 | 是 | 好 | 注册（#58/#59）；映射/面板：content/fontSize/opacity/rotate/gap/height，字体色取 `--lc-text`（#57/#58） |
| 头像 `lcAvatar`（`avatar` 节点） | 保留自定义 `lcAvatar` | 是 | 是 | 好 | 注册（#58/#59）；安全：`src` 同安全图片地址白名单（#57/#62）；面板（#58） |
| 描述列表 `lcDescriptions`（`descriptions` 节点） | 保留自定义 `lcDescriptions` | 是 | 是 | 中 | 注册（#58/#59）；映射/面板：title/columns/border/items（1-30 项，v2 为「描述项 JSON」文本域；可保留或改表格化，记为体验增强项，#58/#62） |
| 段落 `lcParagraph`（`paragraph` 节点） | 保留自定义 `lcParagraph` | 是 | 是 | 好 | 注册（#58/#59）；映射/面板：content（≤2000，保留换行）/align（#57/#58） |
| Markdown `lcMarkdown`（`markdown` 节点） | 保留自定义 `lcMarkdown` | 是 | 是 | 好 | 注册（#58/#59）；安全：`marked` 解析 + DOMPurify 清洗（#59/#62 保留）；面板：title/content（≤20000）（#58） |
| 条形码 `lcBarcode`（`barcode` 节点） | 保留自定义 `lcBarcode` | 是 | 是 | 好 | 注册（#58/#59）；映射/面板：content（≤80）/format（CODE128/CODE39/EAN13）/width/height/showText；非法内容错误态（#57/#59） |
| 二维码 `lcQrcode`（`qrcode` 节点） | 保留自定义 `lcQrcode` | 是 | 是 | 好 | 注册（#58/#59）；映射/面板：content（≤1000）/size/level；主题切换重生成（#57/#59） |
| 音频 `lcAudio`（`audio` 节点） | 保留自定义 `lcAudio` | 部分 | 是 | 好 | 注册（#58/#59）；安全：`src` 仅 http(s)/站内路径；不校验资源可达性（v2 已知取舍保留，#62）；面板：title/src/autoplay/loop（#57/#58） |
| 视频 `lcVideo`（`video` 节点） | 保留自定义 `lcVideo` | 部分 | 是 | 好 | 同音频；另 poster 白名单、width/height/controls/autoplay/muted/loop（#57/#58/#62） |
| 内嵌页面 `lcIframe`（`iframe` 节点） | 保留自定义 `lcIframe` | 部分 | 是 | 好 | 注册（#58/#59）；安全：`src` 仅 `http(s)://` 绝对地址、`referrerpolicy="no-referrer" loading="lazy"`（#57/#62）；已知限制：不检测目标站点 X-Frame-Options（v2 文档已记，#62 保留） |
| 下拉菜单 `lcDropdown`（`dropdown` 节点） | 保留自定义 `lcDropdown` | 部分 | 是 | 中 | 注册（#58/#59）；映射：label/trigger/buttonStyle/items（1-20 项，`items[].events.click`）（#57）；事件：菜单项点击脚本走统一事件脚本执行（`$inject={api,ctx}`），配置弹窗复用共享事件配置（#59/#61/#62）；面板：沿用「菜单项 JSON」文本域（#58/#62） |

### 2.10 模板（5 项）

分组结论：三列布局/四列布局/4×3 表格布局改为「生成官方原生 `fcRow`/`fcTable` 结构的拖拽模板」（不再是自定 `grid`/`table` 节点，模板本身不落库，无旧数据映射）；中文大写金额与时长保留自定义展示节点。

| v2 调色板项（标识；v2 行为） | 归属 → v3 规则（旧→新映射） | 齐全 | 可用 | 好用 | 缺口与修复项（维度 → 票） |
| --- | --- | --- | --- | --- | --- |
| 三列布局 `lcCol3`（`col3`：生成 3 列 `grid`） | 原生 `fcRow` 模板（生成 3 个 `col`，span=8） | 是 | 是 | 好 | 注册模板拖拽规则到原生设计器，产物直接是官方 `fcRow`+3×`col`（#58）；旧表单里的 `grid{cols:3}` 走 `grid→fcRow` 映射（#57） |
| 四列布局 `lcCol4`（`col4`：生成 4 列 `grid`） | 原生 `fcRow` 模板（生成 4 个 `col`，span=6） | 是 | 是 | 好 | 同三列布局（#57/#58） |
| 4×3 表格布局 `lcTable43`（`table43`：生成 4 列 × 12 格 `table`） | 原生 `fcTable` 模板（`props.rule:{row:3,col:4}` + 12 个 slot 单元） | 是 | 是 | 好 | 注册模板拖拽规则（#58）；旧 `table` 节点映射见 1.2 #7（#57） |
| 中文大写金额 `lcChineseAmount`（`chineseAmount` 节点） | 保留自定义 `lcChineseAmount` | 是 | 是 | 好 | 注册（#58/#59）；映射/校验：`source`（可空，须为已存在字段）/`amount`（≤999999999999.99）；`source` 字段值变化时实时重算（#57/#59）；面板（#58） |
| 时长 `lcDuration`（`duration` 节点） | 保留自定义 `lcDuration` | 是 | 是 | 好 | 注册（#58/#59）；映射/校验：`source`（可空，已存在字段）/`seconds`（0-315360000 整数）；实时重算（#57/#59）；面板（#58） |

## 3. 表单级配置审计（10 项）

v2 的表单级配置分散在 `FormDesigner.vue` 的「表单设置」弹窗（`draftEnabled`、`mergeSaveSubmit`、`settings`、`buttons`、绑定流程）与右侧自研面板（组件事件/组件配置/子表单配置/带出字段/字段演进）；v3 按 ADR-0012 全部嵌入原生设计器「表单配置」页签或 LingCraft 配置区块，并随 rule JSON + 表单字段保存。表单级配置继续沿用现有表单记录字段（`draftEnabled`/`mergeSaveSubmit`/`buttons`/`settings`/绑定流程关系），不迁移进 rule 内部（减少视图/流程引用破坏）；表单设计 `option`（labelPosition/size/labelWidth/hideRequiredAsterisk 等）随 rule payload 存储（建议 `{rule, option}`，由 #57 定义）。

| 配置项（v2 存储/入口） | v3 承载位置与规则 | 齐全 | 可用 | 好用 | 缺口与修复项（维度 → 票） |
| --- | --- | --- | --- | --- | --- |
| 启用草稿（`form.draftEnabled`；设置弹窗开关） | 原生「表单配置」页签的 LingCraft 区块；运行时有草稿开关时显示「保存草稿」（跳过必填校验） | 是 | 是 | 好 | 交互：迁入原生表单配置页签（#58）；运行时与 form-create 提交校验/按钮的关系：草稿保存需跳过必填校验并保留草稿字段（#59）；工作台草稿编辑沿用（回归，Seam B，#59） |
| 合并保存与提交（`form.mergeSaveSubmit`；设置弹窗开关） | 原生「表单配置」页签；开启后不显示单独「保存」，只显示「提交」（一步保存+发起审批；无流程时按保存） | 是 | 是 | 好 | 交互：迁入原生表单配置（#58）；运行时语义与草稿/审批/标签关闭刷新保持一致（#59）；E2E 回归（#62） |
| 绑定流程（`flow_def.formId`；设置弹窗「绑定流程」区块，可多流程、跳转新建） | 原生「表单配置」页签的 LingCraft 区块；多流程时运行时选择流程，支持发起人自选节点审批人选择 | 是 | 是 | 好 | 交互：迁入原生表单配置（#58）；运行时提交审批/发起人自选/权限（`X-Menu-Id` + `menu:<menuId>:submit`）在 form-create 提交链路中保留（#59） |
| 表单按钮配置（`form.buttons: FormButtonConfig[]`，引用 `sys_button` 目录；布局 `button` 节点同样引用 `buttonId`） | 原生「表单配置」页签：标准按钮（固定、不可增删）+ 表单自定义按钮（内联：名称/图标/位置/样式/`click` 事件，复用 #61 共享事件配置弹窗，权限码按所属菜单按钮键授权） | 部分 | 部分 | 中 | 模型：v3 已移除按钮管理应用与菜单按钮配置（#47/#48），`/api/buttons/catalog` 仅只读按钮定义目录并兼容旧配置（#66 清理无引用旧自定义按钮）——v2「从按钮目录选按钮」不可延续（#58/#62）；迁移：旧 `buttons`/布局 `button` 节点中标准按钮引用→内置动作按钮（提交/保存/保存草稿/重置），旧自定义按钮定义（`type=custom` 含 script）→内联自定义按钮并保留 `api/ctx` 注入（包装为 `click` 事件）（#62，服务端兼容结构 #57）；事件配置弹窗共享（#61）；运行时按权限显示与执行（#59） |
| 表单事件（`settings.events.onSubmit/onReset`，用户脚本执行器） | 原生「表单配置」页签事件区块：`onSubmit`/`onReset` 使用共享事件配置弹窗（`function onSubmit($inject){...}`，`$inject={api,ctx}`）；其余原生表单事件（onCreated/onMounted/onBeforeUnmount/onReload/onChange/beforeSubmit/beforeFetch）首版不开放（隐藏原生 `formCreate_event` 或只暴露两项） | 部分 | 是 | 好 | 事件：v2 脚本体→`$FNX:` 函数包装与保存语法校验（#57）；配置：原生 `formCreate_event`（9 个事件 + FnConfig）与共享弹窗取舍——推荐隐藏原生并使用共享弹窗/或仅保留 onSubmit/onReset（#58）；运行时执行、防重入、错误提示不阻塞（#59）；共享弹窗复用（#61） |
| 表单基础配置（`settings.labelPosition/labelWidth/size/hideRequiredAsterisk`） | 原生表单配置 `option`（labelPosition、labelWidth、size、labelSuffix、hideRequiredAsterisk、showMessage、inlineMessage、class 等）；v2 的 `%`/`auto` 标签宽度与原生 `SizeInput` 需兼容（归一或校验提示） | 部分 | 是 | 好 | 契约：option 的存储/校验/读取（#57）；表单配置页签启用原生项并隐藏不适用项（class/labelSuffix 是否开放由 #58 定）；运行时把 option 传入 `formCreate`（`labelPosition/labelWidth/size/hideRequiredAsterisk/showMessage/inlineMessage`）并验证双主题样式（#59）；labelWidth 兼容 `%`/`auto`/`px`（#57/#59） |
| 提交/重置按钮配置（`settings.submitButton/resetButton: {visible,text}`） | 原生 `_submitBtn.show`/`_resetBtn.show` 只控显隐；文案自定义与 LingCraft 运行时动作按钮（保存/保存草稿/提交/重置/审批）由 LingCraft 表单底部按钮区承担（`settings` 保留） | 部分 | 是 | 好 | 映射：`visible`→原生 `_submitBtn.show`/`_resetBtn.show` 或由 LingCraft 底部按钮区统一控制（避免双份按钮，建议统一由 LingCraft 底部区，原生 `_submitBtn.show=false` 隐藏原生的，#59）；文案保留 v2 `text`；`submitButton.visible=false` 语义仍是隐藏标准「保存」按钮、`text` 在合并保存与提交时作为提交按钮文案（沿用 v2 文档，#59 回归）；表单配置区块（#58） |
| 组件横切配置（校验 `rules`、样式 `style`、自定义 `props`、联动 `control`、公式 `computed`；v2 右侧「组件配置」面板） | 原生右侧「组件」页签：属性/校验/样式/事件/联动（`showPropsForm/showValidateForm/showStyleForm/showEventForm/showControl/showCustomProps` 打开）；LingCraft 增强（条件行联动、安全公式、自定义 props 标量、组件事件）以 LingCraft 配置区块嵌入或接管原生对应区域 | 部分 | 部分 | 好 | 详细口径见第 4 节；关键：官方校验/样式/事件/联动的数据格式与 v2 不同，需服务端白名单化（#57）、运行时编译/执行（#59）、设计器面板接入（#58）与安全规则保留（#62） |
| 字段演进（编辑态修改已保存字段类型、隐藏/停用；受控 DDL：只 ADD/MODIFY、不 DROP；保存前风险确认） | 原生设计器「表单配置」页签的 LingCraft 区块（或保留右侧字段演进面板）；保存时由 rule 派生新字段集合与旧字段对比 | 部分 | 是 | 好 | 契约：rule 更新时派生字段类型变化触发既有演进校验/DDL；`hidden` 停用标记在 rule 中表达（推荐 `props.lcHidden`/派生字段 `hidden`，避免与原生 rule.hidden（渲染隐藏）混淆）（#57）；设计器面板保留（#58）；运行时停用字段不显示/不入参（#59）；旧字段隐藏标记映射（#57） |
| JSON 导入导出（`designerRules` 导出/下载/导入） | 原生左侧 JSON 模块（保留组件/JSON，关闭 AI/多语言）+ 顶部工具栏导入导出；导出当前 rule JSON（+ option）；兼容旧 `fields/layout` 与旧 designerRules 导入 | 部分 | 是 | 中 | 契约：导入校验/规范化走 #57；旧 JSON（`_fc_drag_tag`/`lcBizType` 标记）识别转换（#57）；设计器保留 JSON 模块与导入导出入口、关闭 AI/多语言/设备等（#58）；E2E 往返（#62） |

---

## 4. 横切能力审计（对照维度）

### 4.1 属性（props）

- **v2 现状**：`FormField.props` 仅接受「字符串/数字/布尔标量」且拒绝保留属性（`RESERVED_CUSTOM_PROPS`），组件属性依赖设计器自定义 props 文本（如 `maxlength=20`）或右侧自研面板；大量官方属性（rows/autosize/clearable/filterable/allowHalf/listType…）不可配置。官方原生属性面板（`showPropsForm`）已按组件暴露完整 props（`src/config/rule/*.js` 的 `props()`），且支持对象/数组（`tree.props/data`、`cascader.props/options`、`upload.headers/data`）与函数（`beforeUpload/beforeRemove/remoteMethod`）。
- **v3 口径**：属性统一存 rule `props`（JSON）；服务端按组件类型白名单/结构校验（允许 JSON 对象/数组，拒绝 `on*`、`formCreate*` 注入键、`dangerouslyUseHTMLString` 等危险键；函数仅允许出现在白名单事件/钩子位置，且必须为 `$FNX:` 字符串）（#57）；原生组件属性面板直接提供官方属性（#58）；自定义组件补齐 props 面板（#62）。
- **缺口**：G57-8（props 安全白名单）、G58-2（业务组件属性面板为空）、G62-3（业务组件面板完善）。

### 4.2 校验（validate）

- **v2 现状**：`FieldRule` 仅 `minLength/maxLength/pattern/custom(正则)`；服务端保存时校验正则合法性并在写入记录时执行；不支持 `email/url/number/integer/array` 等内置规则与自定义函数校验。
- **官方能力**：designer `validate` 面板（`src/config/base/validate.js`：`$required` + `validate` 数组），各组件 `validate` 白名单不同（`string/url/email/number/integer/float/array/object` 等）并可添加 `pattern` 与自定义规则（`Validate.vue`，可含函数）。
- **v3 口径**：rule `validate` 数组为准（`$required` 或 `required:true` 归并）；服务端白名单：可序列化规则（`required/string/url/email/number/integer/float/array/pattern/len/min/max/minLength/maxLength/range` 等按组件允许集），**拒绝函数型校验器**（`$FNX:`/函数）返回 400；记录写入服务端按同一规则执行（与前端校验一致）；v2 `rules[]` 转换：`minLength/maxLength/pattern/custom(正则)` → 对应 `validate` 项，`required` 从 `field.required`→`$required`（#57）；前端/运行时按 rule `validate` 执行（#59）。
- **其他**：子表单/表格表单逐行校验、上传数量/类型、日期区间起止顺序、联动条件等校验保留；错误提示中文文案沿用 v2。
- **缺口**：G57-4、G59-2、G62-2。

### 4.3 样式（style / class / id）

- **v2 现状**：`FieldStyle {id, className, style: string}`，行内样式经安全过滤（拒绝 `<>{}/expression/javascript:/url(` 等危险内容）。
- **官方能力**：rule `style` 为对象（`StyleConfig` 可视化编辑）、`class`/`id` 字符串；designer 的 style 面板对容器与组件均可用。
- **v3 口径**：rule `style`（对象）+ `class` + `id` 为准；v2→v3：`style.id→rule.id`、`className→rule.class`、`style(字符串)→style 对象`（解析 `k:v;` 列表，非法 400）；服务端安全白名单保留并加强：属性名列/值字符集限制，禁 `url(`、`expression`、`javascript:`、`<>{}/`、`@import`、`behavior`（#57）；运行时样式作用在组件根节点（#59）。
- **缺口**：G57-7、G59-2、G62-2。

### 4.4 事件与脚本（含共享事件配置）

- **v2 现状**：字段 `events.change/click`、按钮/菜单项 `events.click`、表单 `settings.events.onSubmit/onReset`；脚本为脚本体（`AsyncFunction('api','ctx', code)`），由 `web/src/utils/script-runner.ts` 与 `form-script-api.ts` 执行；`api = getValues/getValue/setValue/submit/saveDraft/reset/openForm/openView/callApi/message/confirm`，`ctx = {recordId, menuId, user}`。
- **官方能力**：designer 右侧 Events（`EventConfig.vue` + `FnEditor.vue`）按组件事件白名单（`rule/*.js` 的 `event`，如 input：blur/focus/change/input/clear；select：change/visibleChange/removeTag/clear/blur/focus；tree：nodeClick/checkChange/…）配置 `on`，保存为 `$FNX:function xxx($inject){...}`；官方运行时 `$inject = {api(官方 form-create api), self, args}`；核心 `loadFn` 解析 `on`/`props`/`deep`，`loadCtrl` 解析 `control[].handle`。
- **v3 口径（统一事件契约，供 #58/#59/#61/#62）**：
  1. 共享事件配置弹窗（#61 抽取，表单设计器/表单按钮/视图自定义按钮复用）：事件列表 + 代码编辑器，脚本形如 `function click($inject) { const { api, ctx } = $inject; ... }`；`$inject` 注入 LingCraft `api`（v2 表单动作 API）与 `ctx`（recordId/menuId/user），并附带 `self`（当前规则）与 `args`（原始事件参数）；保存仅做语法编译校验，运行时错误 toast 提示不阻塞。
  2. 存储：仍写入 rule 的事件字段（`on: { change: '$FNX:function change($inject){...}' }`），以便原生运行时可直接解析与 designer 回显；#59 适配层对 LingCraft 自定义组件/原生组件统一注入 LingCraft `{api, ctx}`（包装 form-create 的 `$inject`，将 `api` 替换/合并为 LingCraft 表单动作 API，保留 `self/args`）。
  3. 旧脚本迁移：v2 脚本体自动包装为 `function <event>($inject){ const { api, ctx } = $inject; <原脚本> }`（#57 转换器）；旧 `FormField.events`/`FormAuxButtonItem.events`/`Dropdown.items[].events`/`FormSettings.events` 同样处理。
  4. 设计器面板：原生 Events 面板（`showEventForm`）与共享弹窗择一（推荐：原生右侧事件区域替换为共享弹窗入口，或保留原生面板但在保存前把 `$FNX:` 规范化为共享契约；#58 与 #61 对齐）。
  5. 安全：服务端仅接受 `$FNX:` 字符串且语法可编译；拒绝任意函数值/可执行注入（#57）；事件名按组件白名单（`on` 键白名单，未知事件 400 或忽略）。
- **缺口**：G57-5、G58-6、G59-2、G61-1/G61-2、G62-4。

### 4.5 联动与公式（control / computed）

- **v2 现状**：
  - `control: {show?: FieldConditionGroup, disable?: FieldConditionGroup}`，条件组 `{logic: 'and'|'or', conditions: [{field, operator, value?}]}`，运算符统一 15 种（`eq/ne/contains/notContains/startsWith/endsWith/gt/gte/lt/lte/between/isNull/notNull/in/notIn`，与视图/看板/流程共用 `condition_value.ts` 语义），`web/src/views/form/field-control.ts` 求值。
  - `computed`：安全白名单公式（`server/app/module/form/lib/formula.ts` 语法/函数校验 + `web/src/utils/formula.ts` 求值），仅 `COMPUTED_ALLOWED_TYPES` 标量/文本类字段；运行时随字段值变化重算并写回。
- **官方能力**：`control: [{rule:[字段名], condition, value, method:'display'|'disabled'|'hidden'|'required'|'if', handle?}]`；`condition` 内置 33 种（`==/!=/>/>=/</<=/in/notIn/on/notOn/between/notBetween/empty/notEmpty/pattern/beforeDay/afterDay/...`）；`handle` 可为 `$FNX:` 函数（`loadCtrl` 用 `parseFn` 解析，`handleFn(val, api)`）；`computed` 为 prop→函数映射（非 JSON 友好）。
- **v3 口径**：
  1. 联动存储为原生 `control` 数组：单条件映射 `eq→==`、`ne→!=`、`gt→>`、`gte→>=`、`lt→<`、`lte→<=`、`between→between`、`in→in`、`notIn→notIn`、`isNull→empty`、`notNull→notEmpty`；`contains/notContains/startsWith/endsWith` 用 `pattern`（正则转义/锚定）或 `$FNX:handle` 表达；v2 `and` 条件组→单个 control 项 + `$FNX:handle`（通过 `api` 读多字段值求值），`or` 条件组→多个 control 项（OR 语义）或 `$FNX:handle`；`show→method:'display'`、`disable→method:'disabled'`（#57 转换、#59 运行时）。
  2. 配置交互保留 LingCraft「条件行」面板（每行：字段 运算符 [值]，15 运算符，and/or 选择）——比官方原始 `_control` JSON 编辑好用（原则 3），放在原生设计器右侧 LingCraft 配置区块或自定义属性面板中（#58/#62）；写入时序列化为原生 `control`。
  3. 公式保留 LingCraft 安全白名单求值器（不执行任意 JS，服务端语法/函数校验，见 `FORMULA_FUNCTIONS`）：在 rule 中以 LingCraft 扩展字段保存（建议 `props.lcComputed` 字符串或 `on` 外的专用键，避免与官方函数式 `computed` 冲突），#59 运行时监听字段变化重算并写回（兼容 `setValue` 更新、只读展示）；旧 `computed` 字符串原样迁移（#57）。
  4. 校验：`COMPUTED_ALLOWED_TYPES` 维持；`control` 字段引用须存在且运算符在字段类型白名单内（沿用 `condition_value.ts`）；嵌套条件组（v2 未支持）继续不支持。
- **缺口**：G57-6、G58-3、G59-2、G62-5。

### 4.6 数据读写、服务端派生与字段演进

- **字段派生**：服务端以 rule 为准派生 `fields`（`FormField` 读模型，供现有记录校验/视图/看板/流程/显示字段复用）与 `layout`（`FormLayoutNode` 读模型）；派生规则见 1.4 与 0.3；`rule.field` 即列名（不得更名）；未知/不支持的 rule 类型或结构返回 400（#57）。
- **物理列与 DDL**：沿用 `FIELD_COLUMN_TYPES` 与受控 DDL（ADR-0002：可加列/改类型、不可删列、软删表单不 DROP 表）；字段演进（改类型/隐藏停用）沿用 v2 校验与风险提示；旧记录列不变（#57）。
- **记录读写**：服务端按派生字段类型执行既有 `normalizeFieldValue`/业务组件校验/子表单与表格表单逐行校验/上传规范化；表单响应同时返回 `rule`（新）与 `fields`/`layout`（兼容派生），旧客户端/视图/流程继续工作（#57）。
- **运行时写入**：原生 `@form-create/element-ui` 负责取值；LingCraft 适配层负责：提交/草稿/审批/重置/按钮动作、`X-Menu-Id` 与按钮权限、草稿去尾空行（infiniteTableForm）、上传值规范化、只读/禁用（审批中、计算字段、联动）、记录回显（旧值→控件值，如 upload/dateRange/tree/cascader）、字段演进停用字段不入参、审批记录组件上下文（#59）。
- **派生显示字段**：业务组件 `<列名>Name/Names/Title` 与系统字段（`VIEW_SYSTEM_FIELDS`）不变，视图列/筛选/看板/流程引用旧字段名不回归（#57 回归断言）。
- **缺口**：G57-1~G57-3、G57-9~G57-11、G59-1~G59-6。

### 4.7 旧数据映射总则（兼容约束）

1. **列名不变**：`rule.field` = 旧 `FormField.name`；不重命名、不改物理列。
2. **值格式不变**：见 1.4 派生类型表，逐类保持 v2 值格式（日期/时间字符串、区间数组、JSON 数组/对象、布尔、数值、上传 `{id,name,url}[]`、富文本/签名 data URL/HTML 文本、子表单/表格表单行对象数组、业务组件 ID/ID 数组等）。
3. **旧表单转换**（#57）：`fields + layout` → rule JSON；幂等、可往返（转换后再保存，派生 fields/layout 与转换前语义一致，允许布局节点结构升级为官方结构如 `grid→fcRow`）；转换失败的组件/结构不静默丢弃，返回明确错误。
4. **旧 designerRules JSON 导入**：按 `_fc_drag_tag` / `props.lcBizType` 识别自定义组件；旧布局包装（`lcGroup`/`lcDateTime`/`lcMultiSelect`/`lcTable`/`lcSubform`/`lcTableForm`/`lcCol3` 等）识别并转官方结构；`_fc_drag_tag` 保留。
5. **未识别/已退役类型**：服务端对直接提交的旧 `field.type` 仍可通过转换后接受；对无法映射的旧规则返回 400 并指明字段。
6. **旧记录读取**：不需要数据迁移（列与格式不变）；仅当组件归一化后的值形态不同（如 upload 适配）时在运行时读适配（#59），写回统一规范化（服务端接受旧/新向量并落旧形态）。
7. **映射回归**：Seam A 覆盖旧表单转换与记录读写回归（#57）；Seam B 覆盖旧表单打开编辑、旧记录打开/编辑/保存（#58/#59/#62）。

### 4.8 交互好用度（保留与增强）

| 保留/增强项 | 理由 | 落地票 |
| --- | --- | --- |
| 共享事件配置弹窗（事件列表 + 代码编辑器，`function xxx($inject)`） | 与 #61 视图按钮一致，避免原生 EventConfig 的 `$FNX:` 细节暴露给管理员 | #61（抽取）、#58/#62（复用） |
| 条件行联动配置 + 安全公式面板 | 比原生 `_control` JSON 编辑与函数式 `computed` 更安全好用 | #58/#62（面板）、#57/#59（存储/执行） |
| 带出字段映射面板（弹窗选择器） | 业务组件特有配置，需保留 | #58/#62 |
| 子表单/表格表单列配置（子字段列表）生成子规则 | 比在原生 designer 内逐列拖子组件更高效；同时保留官方 `tableFormColumn` 列编辑 | #58/#62 |
| 字段演进面板 | 原生无此能力，v2 交互清晰（改类型/隐藏停用 + 风险提示） | #58 |
| 图表/展示/Mermaid/模板属性面板（含 JSON 文本/校验提示） | 官方无对应组件，已有面板可用 | #58/#62 |
| 原生右侧属性/校验/样式/事件面板 | 属性覆盖与校验能力大幅超过 v2 自定义 props 文本 | #58 |
| 表格布局升级 `fcTable`（colspan/rowspan）与分栏逐列 span | 原生能力，优于 v2 简单网格/等分 | #58/#62 |

---

## 5. 缺口修复清单（按归属票）

> 说明：编号供后续票引用；同一缺口涉及多票时只在主归属票列出，并在其它票注明「依赖」。

### 5.1 #57 表单 rule 契约、服务端适配与旧表单自动转换

- **G57-1 rule JSON 契约与校验**：服务端接受 `{rule, option}`（同时兼容仅 rule 数组）；白名单校验 rule 结构/类型/字段名/重复列名；未知类型/结构 400；响应携带 `rule`，并保留 `fields`/`layout` 派生读模型。
- **G57-2 rule 派生字段与布局**：实现 0.3/1.4 的派生规则（含 `_fc_drag_tag` 区分 `password`/`dateRange`/`space`/`text`；`group`→subform、`tableForm`→tableForm、`subForm`/`fcRow`/`elTabs`/`elCollapse`/`elCard`/`fcTable` 布局、`lc*` 自定义映射、展示/图表/弹层/模板节点不建列）；派生结果保持既有 `FormField`/`FormLayoutNode` 语义供记录/视图/看板/流程复用。
- **G57-3 旧表单自动转换**：`fields/layout` → rule JSON 转换器（覆盖 1.2/1.4 全部映射：`grid→fcRow`、`tabs→elTabs`、`group→subForm`、`collapse→elCollapse`、`table→fcTable`、`subform→group`、`tableForm(Pro)→tableForm`、`auxButton(Group)→elButton(Group)`、`html/image/text/title/divider/alert/tag/space`、布局容器/展示/图表/Mermaid/弹层/按钮/审批记录等）；旧 `designerRules` 导入按 `_fc_drag_tag`/`lcBizType` 识别；转换幂等。
- **G57-4 校验规则白名单**：rule `validate`（含 `$required`）可序列化规则白名单与结构校验；函数型校验 400；记录写入复用同一规则（与前端一致）；v2 `rules[]` 映射规则。
- **G57-5 事件脚本校验**：rule `on`（字段/按钮/表单/菜单项）仅接受 `$FNX:` 字符串并编译语法校验；旧 v2 脚本体→`$FNX:function` 包装；事件名按组件白名单；表单事件限 `onSubmit/onReset`（其余首版 400 或忽略策略由 #57/#58 对齐）。
- **G57-6 联动与公式**：原生 `control` 数组 + `condition/value/rule/method` 白名单与 `$FNX:handle` 编译校验；v2 `{show,disable}`→原生 `control` 转换（15 运算符映射，and→handle，or→多项）；公式 `COMPUTED_ALLOWED_TYPES` 与 `assertFormulaSyntax` 保留并存放于约定扩展键。
- **G57-7 样式安全**：rule `style` 对象、`class`、`id` 校验与危险内容过滤（禁 `url(`/`expression`/`javascript:`/`<>{}/`/`@import` 等）；v2 style 字符串→对象转换。
- **G57-8 props 白名单**：按组件类型允许 JSON 对象/数组 props（tree/cascader/upload/tableForm 等）；拒绝 `on*`、`formCreate*`、`dangerouslyUseHTMLString` 等危险键；拒绝函数值（`$FNX:` 仅允许在事件/钩子白名单键）；与列类型冲突的配置（`slider.range`、`switch.activeValue/inactiveValue`、`elTreeSelect.multiple`、`input.type` 非 text、`select.remote/allowCreate`、`radio/checkbox/select` 多级 options、`elAlert.dangerouslyUseHTMLString`、`elButton.nativeType='submit'`）返回 400 并给中文提示。
- **G57-9 字段演进**：rule 更新对比派生字段类型变化，复用现有演进校验/受控 DDL；停用/隐藏标记在 rule 中的表达与旧字段一致；不 DROP 列。
- **G57-10 表单按钮数据准备**：兼容旧 `buttons`/布局 `button`（`buttonId` 目录引用）读取；为新内联自定义按钮结构预留服务端校验（与 #62 对齐）；`sys_button` 旧目录只读兼容。
- **G57-11 Seam A 覆盖**：rule 保存/读取/旧表单转换/旧 designerRules 导入/DDL 与字段演进/记录读写/视图与流程引用旧字段回归；非法 rule 400。

### 5.2 #58 表单设计器原生重做（@form-create/designer 完整界面与表单配置）

- **G58-1 原生界面**：启用 `FcDesigner` 原生界面（左侧组件/结构树/JSON、顶部工具栏保存/预览/清空/撤销重做、右侧「组件/表单」双页签）；`designerConfig` 打开对应面板（`showBaseForm/showPropsForm/showValidateForm/showStyleForm/showEventForm/showControl/showCustomProps/showFormConfig`），关闭 AI/多语言/设备/生成组件/HTML/SQL 预览等；移除 v2 自研工具栏与右侧多段面板（组件事件/组件配置/子表单配置/带出字段/字段演进改挂原生表单配置或 LingCraft 配置区块）。
- **G58-2 调色板与自定义组件注册**：左侧菜单保留官方原生分组（基础/子表单/辅助/布局）并可关闭不需要模块；通过 `addMenu`/`addDragRule` 注册 LingCraft 分组（业务组件、高级表单、数据/表格、图表、Mermaid、弹层、展示、模板、LingCraft 布局）与全部自定义 drag rule；以 `FcDesigner.component` 注册自定义运行时组件（预览可用，复杂组件可降级占位）；补齐业务组件 props 面板（当前多为空）。
- **G58-3 表单配置页签嵌入**：在原生「表单」页签嵌入 LingCraft 区块：启用草稿、合并保存与提交、绑定流程、表单事件（onSubmit/onReset，共享事件配置弹窗）、提交/重置按钮文案与显隐、表单自定义按钮（内联，#62）、字段演进；隐藏或接管原生 `formCreate_event` / 不适用原生表单项（`hiddenFormConfig`）。
- **G58-4 组件默认规则与默认 props**：日期/时间类固定 `valueFormat/format`（`datePicker` 日期/日期时间、`dateRange` 固定 `daterange`、`timeRange` 固定 `HH:mm:ss`）；`switch` 固定布尔；`upload` 默认 `action='/api/files/upload'`（+ 认证由运行时拦截）；`tree`/`elTreeSelect` 统一 `nodeKey='value'`、`props.label='label'`，`elTransfer` 统一 `props.data` 项 `{key,label}`（官方默认 `nodeKey='id'` 需在默认规则/转换器中固定）；`group`/`tableForm` 默认结构与 `tableFormColumn` 子字段生成；自定义组件默认 `field` 前缀与 `props`（与 v2 命名一致）。
- **G58-5 限制与校验**：`denyDrag`/`allowDrag`（子表单 `group` 内禁止嵌套子表单/表格表单；`tableFormColumn` 仅允许子字段白名单组件）；`hiddenItemConfig`/`disabledItemConfig` 隐藏冲突属性（见 G57-8 清单）；字段名只读与唯一性提示；保存前校验（字段名合法、必填选项、非法配置提示）。
- **G58-6 保存/预览/旧表单/JSON**：保存走 rule 契约（`getRule()` 产物 + `getOption()`）；保存后重开一致；预览用原生 ViewForm（或运行时渲染器，需与 #59 协调）；旧表单打开（`fields/layout`→rule 后 `setRule`）；JSON 导入导出（保留 JSON 模块；兼容旧 JSON）；工具栏接入保存/返回/表单名称/表名（新建时）。
- **G58-7 事件面板与共享弹窗**：原生右侧事件区域与共享事件配置弹窗（#61）的接入方式落地（推荐替换为共享弹窗入口或统一保存前规范化）；事件脚本语法错误阻止保存。
- **G58-8 Seam B**：设计器基本流程（新建/拖入原生与 LingCraft 组件/配置/保存/重新打开/预览/旧表单打开/JSON 往返）；既有设计器 E2E 适配。

### 5.3 #59 表单运行时切换 @form-create/element-ui 与 LingCraft 能力适配

- **G59-1 原生运行时与组件注册**：以 `@form-create/element-ui` 渲染 rule JSON + option；注册原生组件与 LingCraft 自定义组件（`formCreate.component`）；注册 designer 内置运行时组件：`FcEditor`（`@form-create/component-wangeditor`）、`FcTitle`、`SignaturePad`、`FcTable`、`TableForm`（深引 designer 内部组件或薄封装，避免引入 designer 根入口的 codemirror/vuedraggable；注意 `signature_pad`/`wangeditor` 传递依赖）；`html` 节点渲染前清洗（或改用 `lcHtml` 包装）；`elImage` 等保持 URL 白名单。
- **G59-2 适配层**：注入 option（labelPosition/labelWidth/size/hideRequiredAsterisk/showMessage/inlineMessage、事件）；`control`（含 `$FNX:handle`）与 `computed`（安全公式重算写回）与 `validate` 对齐服务端；`on` 事件脚本由适配层解析 `$FNX:` 并经 LingCraft 脚本执行器执行（`$inject` 注入 LingCraft `api/ctx` + `self/args`，错误提示不阻塞、防重入）；样式 `style/class/id` 生效；表单级 `onSubmit/onReset` 防重入。
- **G59-3 能力保留**：草稿/合并保存与提交/提交审批（多流程、发起人自选、`X-Menu-Id` 与 `menu:<menuId>:submit` 权限）/重置/标准按钮动作；审批记录组件（记录上下文与刷新）；按钮业务组件（标准动作、旧目录按钮兼容、内联自定义按钮 #62）；用户脚本 API/ctx（`getValues/getValue/setValue/submit/saveDraft/reset/openForm/openView/callApi/message/confirm`）；隐藏域+带出字段写入（触发联动/公式）；子表单（`group` 行增删/逐行校验/不可嵌套）/表格表单族读写；字段演进停用字段；记录新增/编辑/查看/只读；标签关闭与父列表刷新。
- **G59-4 旧值兼容**：记录回显与写回保持旧格式（upload `{id,name,url}[]` 适配组件、dateRange/timeRange 格式、tree/cascader/transfer 值、cell 等）；`infiniteTableForm` 保存去尾空行；只读/禁用/隐藏（审批中、计算字段、联动、停用字段不入参）。
- **G59-5 自定义组件接入**：业务组件、图表/Mermaid/展示节点、布局容器（`lcFlex/lcFlex2/lcCell/lcInlineForm/lcStepForm/lcDialog/lcDrawer/lcValue/模板展示`）以 form-create 自定义组件接入（容器按子规则槽渲染 children；弹窗/抽屉/分步表单需保证非当前可见的 children 字段仍挂载/校验或按约定校验）；图表/Mermaid 主题切换重绘；`lcDropdown` 菜单项事件与 `elButton` 点击事件统一走脚本执行器。
- **G59-6 回归**：Seam A 相关回归（如提交/草稿/审批权限）；既有运行时 E2E（表单业务、组件、脚本、审批、草稿等）全量适配并通过；旧表单与旧记录打开、编辑、保存正常。

### 5.4 #61 视图自定义按钮内联与事件配置（含共享事件配置弹窗）—— 对表单侧的输出

- **G61-1 共享事件配置组件**：抽取独立可复用组件（建议 `web/src/components/event-config/EventConfigDialog.vue` 或相近路径并导出），能力：事件列表 + 代码编辑器；仅允许白名单事件（按钮仅 `click`）；脚本 `function onClick($inject){...}`，`$inject` 注入 `{api, ctx, self?, args?}`（视图用视图动作 API，表单侧用表单动作 API，由宿主注入工厂）；保存仅语法编译校验（错误阻止保存），运行时错误 toast 不阻塞；样式沿用 form-create-designer 风格（事件列表 + 代码编辑器）。
- **G61-2 表单侧接入契约**：表单设计器字段/按钮/菜单项/表单事件复用该组件（#58/#62），保存形态为 rule `on` 的 `$FNX:` 函数；`$inject` 由 #59 适配层注入 LingCraft `api/ctx`；旧 v2 脚本包装迁移一致。
- **G61-3 导出/注册清晰**：组件 props/emit 与宿主 `api` 构造工厂（`apiFactory(ctx)`）可被表单设计器与运行时共用；避免与 designer 原生 `EventConfig.vue` 样式类名冲突（样式隔离）。

### 5.5 #62 表单组件对齐与审计修复（原生替换旧自研同类、业务组件注册、分组 E2E）

- **G62-1 退役与映射收口**：按 1.2 完成 16 项自研同类退役与旧类型/旧记录映射验证（配合 #57 转换器）；清理 v2 遗留的重复实现与配置面板（`designer-rules.ts` 中退役包装规则、`FormDesigner.vue` 自研面板按需保留为 LingCraft 配置区块）。
- **G62-2 原生组件适配修复**：`upload` 值/文件域适配；`fcEditor`（wangEditor 注册、DOMPurify 白名单覆盖 wangEditor 输出、图片上传策略）；`signaturePad`；`elTransfer`/`tree`/`elTreeSelect`/`cascader` 选项结构（扁平→树、valueKey/nodeKey）；`dateRange` 默认类型；`colorPicker` 格式；`inputNumber` 精度；`elImage` 属性/白名单；`elAlert` 禁用危险属性；`elButton` 拒绝 submit。
- **G62-3 业务组件完善**：配置面板（`lcUserSelect`/`lcDeptSelect` 单值属性、`lcUserPicker`/`lcDeptPicker`/`lcRolePicker` `multiple`+带出字段映射、`lcRelation` 目标表单、`lcSerial`/`lcId` 前缀、`lcHidden` 默认值/带出目标、`lcApprovalRecord` 标题、`lcButton`）；运行时交互保持 v2 语义（用户树/部门树、带出写入、关联表单搜索/回显、流水号只读、审批记录刷新）。
- **G62-4 表单按钮业务组件内联自定义按钮**：复用 #61 共享事件配置弹窗（`click` 事件，`$inject={api,ctx}`）；权限码按所属菜单按钮键授权；旧表单自定义按钮（`sys_button` `type=custom` script 与旧 `buttons`/布局 `button` 节点）迁移为内联自定义按钮/标准动作按钮，行为不变；`/api/buttons/catalog` 只读兼容保留。
- **G62-5 表格表单族与子表单**：基础 `tableForm`/`tableFormPro` → 原生 `tableForm`（`min/max`→`props.min/max`；`copyable` 以 LingCraft 扩展或记 5.6 取舍）；`nestedTableForm`/`nestedSubTableForm`/`infiniteTableForm` 保留自定义并补配置面板（主列/嵌套列）；服务端从 `props.columns[].rule` 派生 `subFields` 并维持子字段白名单；子表单/表格表单嵌套限制（服务端 400 + 设计器 `denyDrag`）。
- **G62-6 展示/图表/Mermaid/布局/模板注册**：全部自定义组件注册到原生设计器与运行时；配置面板（图表数据 JSON、Mermaid 源码/配置、展示项 JSON、表格配置 JSON、模板生成 `fcRow`/`fcTable`）；`lcStepForm`/`lcDialog`/`lcDrawer`/`lcValue` 等容器与展示节点渲染/刷新/校验。
- **G62-7 已知取舍收口**：按 5.6 清单在设计器隐藏冲突属性并在文档/提示中说明（或实现增强：如 vxe 双主题、`tableFormPro` 行复制）；`FcTdtMapPicker` 有 Key 选点路径补测或明确占位取舍。
- **G62-8 分组 E2E**：基础字段 / 布局（原生 `fcRow`/`elTabs`/`elCollapse`/`fcTable`/`subForm` 等）/ 业务组件（含带出、流水号、关联表单、审批记录、按钮）/ 表格表单族（含嵌套/无限行）/ 图表与展示 / 事件脚本（字段、按钮、表单事件、共享弹窗）；旧组件类型与旧记录不回归（含视图/看板/流程引用）。

**#62 实施收口记录（2026-12-21）**：

- **G62-1**：#57 转换器/派生已覆盖 1.2 全部退役映射；设计器组件栏不再含 `lcDateTime`/`lcMultiSelect` 等退役包装（旧规则由服务端识别转换）；保留组件全部注册进原生设计器与运行时。
- **G62-2**：`upload` 值/文件域适配、`fcEditor`（运行时以 LingCraft DOMPurify 清洗薄封装接管，保留旧值格式与 XSS 清洗；编辑器内图片上传首版禁用，记 5.6 #11）、`signaturePad`、`tree`/`elTreeSelect`/`elTransfer`/`cascader` 默认 `nodeKey='value'`/`props.label='label'`/`data[{key,label}]`；日期/日期区间/时间/时间区间缺省 `type`/`isRange`/`format`/`valueFormat` 服务端固定（`dateRange` 默认 `daterange`+`YYYY-MM-DD`）；`colorPicker` 放宽为 `#RGB/#RRGGBB/#RRGGBBAA` 与 `rgb()/rgba()`（列 VARCHAR(32)）；`inputNumber.precision` 服务端限制 0-4（DECIMAL(18,4)）；`elImage`/`elAlert`/`elButton`（拒绝 submit）沿用 #57 白名单。
- **G62-3**：业务组件配置面板补齐：`lcUserSelect`/`lcDeptSelect`（占位提示）、`lcUserPicker`/`lcDeptPicker`/`lcRolePicker`（多选+带出字段映射，LingCraft 扩展面板）、`lcRelation`（目标表单下拉）、`lcSerial`/`lcId`（前缀）、`lcHidden`（默认值/隐藏字段+带出目标）、`lcApprovalRecord`（标题）、`lcButton`（标准动作/内联自定义按钮/事件配置）。
- **G62-4**：表单按钮业务组件接入内联自定义按钮（`lcButton` rule：`props.action` 内置标准动作 `save/saveDraft/submit/reset` 或 `props.key` + `on.click` 内联自定义按钮；表单级 `buttons` 支持 `{ action:null, buttonId:0, key, label, icon, buttonStyle, position, visible, sort, events }`）；复用 #61 共享事件配置弹窗（`click`，`function onClick($inject){...}`，`$inject={api,ctx}`）；权限码按所属菜单按钮键授权 `menu:<menuId>:custom:<key>`（内部定义行 `custom:form:<formId>:<key>` 不进旧按钮目录，表单级配置行 `ownerType=form` 聚合进角色授权树）；旧 `sys_button` `type=custom` 引用（表单级 `buttons`、rule `lcButton`、旧布局节点）启动幂等迁移为内联自定义按钮/标准动作按钮（原 script 包装为 `$FNX:` 函数体或函数源码，保留 api/ctx 与 await 语义），授权与遗留角色授权同步迁移；`/api/buttons/catalog` 只读兼容保留（不含内联定义行）。
- **G62-5**：基础 `tableForm` 采用原生 `tableForm`+`tableFormColumn`，补充 `props.copyable` 行复制开关（LingCraft 扩展，`rowConfig.copyable` 驱动运行时行复制）；嵌套表格表单族保留自定义并补主列/嵌套列配置面板（`LcSubFieldsConfig`，子字段白名单 10 种、嵌套仅一层），服务端从 `props.subFields`/`props.nestedSubFields` 派生并校验。
- **G62-6**：展示/图表/Mermaid/布局/模板全部注册到原生设计器与运行时；新增布局模板拖拽规则 `lcCol3`/`lcCol4`/`lcTable43`（拖入即生成官方 `fcRow`+`col` / `fcTable` 4×3 单元格，模板不落库）；容器与展示节点沿用 #59 运行时适配。
- **G62-7**：已知取舍项已在设计器隐藏或由服务端 400 兜底（`input.type`、`slider.range`、`switch.activeValue/inactiveValue`、`select.remote/allowCreate`、`elTreeSelect.multiple`、`upload.action`/钩子、`elButton.nativeType=submit`）；5.6 列表其余限制（`password` 不脱敏、表单内图表仅静态 JSON、`vxeTable` 默认样式、`fcEditor` 图片上传、`FcTdtMapPicker` 有 Key 路径未自动化、`iframe`/`audio`/`video` 资源校验）保留为已记录取舍。
- **G62-8**：分组 E2E 由既有 `form*.spec.ts`（基础字段/布局/业务组件/表格表单族/图表与展示/脚本/选择器/增强）与本票新增用例（表单内联自定义按钮与共享事件配置弹窗、旧按钮目录引用兼容）覆盖。

### 5.6 已知取舍与首版限制（12 项）

| # | 取舍/限制 | 原因 | 归属/备注 |
| --- | --- | --- | --- |
| 1 | `select` 的 `remote`/`allowCreate` 隐藏并由服务端拒绝 | 动态选项与「值必须命中 options」的服务端记录校验冲突 | #57/#62 |
| 2 | `slider` 的 `range=true` 隐藏/拒绝 | 产出数组与 DECIMAL(18,4) 列不兼容 | #57/#62 |
| 3 | `switch` 的 `activeValue/inactiveValue` 固定为布尔 | TINYINT(1) 列与旧记录布尔值 | #57/#62 |
| 4 | `elTreeSelect` 仅单选（`multiple=false`） | 旧列 VARCHAR(64)；多选改用 `select multiple`/`tree` | #57/#62 |
| 5 | `input` 的 `props.type` 仅 `text`（textarea/password 走对应组件） | 保持派生字段类型与列类型稳定 | #57/#62 |
| 6 | `radio`/`checkbox`/`select` 选项仅一级扁平（`options` 不允许多级 `children`） | v2 服务端选项校验仅一级；`cascader`/`tree`/`elTreeSelect`/`elTransfer` 支持树形 | #57/#62 |
| 7 | 子表单内不可嵌套子表单/表格表单；嵌套表格表单仅一层 | ADR-0008 约束与 v2 校验 | #57/#58/#62 |
| 8 | `password` 字段在记录/视图/导出中不脱敏 | v2 既有行为，脱敏影响视图/回显/脚本读取 | #62 记录（如需要另立票） |
| 9 | 表单内 ECharts 数据源仅静态 JSON；`lcValue` 不嵌入任意宿主组件/公式 | v2 既有取舍；表单聚合仅看板侧 | #62 记录 |
| 10 | `vxeTable` 沿用 vxe 默认样式，未做双主题深度皮肤 | v2 既有取舍；可在 #62 评估增强 | #62 |
| 11 | `fcEditor` 编辑器内图片上传首版禁用（或接文件域），HTML 清洗白名单需覆盖 wangEditor 输出 | 避免未受控上传与 XSS；白名单需回归 | #62 |
| 12 | `FcTdtMapPicker` 有 Key 路径未自动化实测；`iframe` 不检测 X-Frame-Options；`audio/video` 不校验资源可达性 | 沿用 v2 已知限制；#62 补测或明确占位提示 | #62 |

> 另：`tableFormPro` 行复制 `copyable`、`descriptions`/`dropdown` 的 JSON 文本配置、`select`/`checkbox` 等原生部分属性暴露范围由 #58/#62 在实现时按成本决定「做薄增强」或「记取舍」；`sys_button` 旧目录只读保留（#47/#48 已定）。

### 5.7 实施顺序与验收依赖

1. **#57** 先落 rule 契约/派生/旧转换/校验白名单（Seam A），提供 `{rule, option}` 响应与旧表单兼容；#58/#59 均依赖其契约。
2. **#58 与 #59 可并行**（同一契约下）：设计器出 rule JSON，运行时吃 rule JSON；建议先用官方原生组件跑通「新建-拖入-保存-重开-运行时」纵切，再接自定义组件。
3. **#61** 产出共享事件配置组件后，由 #58/#62 接入表单侧；在此之前 #58 可用临时入口，契约（`$FNX:` + `$inject={api,ctx}`）先定。
4. **#62** 收口原生替换适配、业务组件面板/运行时、按钮内联与迁移、分组 E2E；每组合格后按 2.x 表逐项核对三档结论。
5. 验收口径：本清单每个组件「齐全/可用/好用」结论为目标；5.6 取舍项须在设计器/文档显式说明；旧表单/旧记录/旧视图/旧流程引用不回归。

---

## 6. 给后续票的关键提示与遗留风险

### 6.1 给 #57/#58/#59/#61/#62 的关键提示

- **命名陷阱**：官方 designer `group`=子表单（`props.rule` 存子规则，运行时 `fc-group`，值为行对象数组）、`subForm`=分组（`props.rule` 存子规则，运行时 `fc-sub-form`）；`tableForm` 的列在 `props.columns[].rule`；`space`/`text` 产物是 `type:'div', native:true`（靠 `_fc_drag_tag` 区分）；`password` 产物是 `input`+`props.type='password'`；`dateRange` 默认 `datetimerange`（必须改 `daterange`）。
- **rule 结构**：`getRule()` 已应用 `parseRule`（`group`/`subForm`/`tableForm` 子节点移入 `props`，`_fc_drag_tag` 保留、`_control/_on/_computed` 合并为 `control/on/computed`）；`getOption()` 单独取表单配置；保存/读取应按此形状解析，不要假设 children 总在 `children`。
- **运行时注册**：`@form-create/element-ui` 只内置 Element Plus 别名组件（见 `src/core/alias.js`：`group→fc-group`、`subForm→fc-sub-form`、`select→fc-select` 等）与 `@form-create/component-elm-*`；`fcEditor/fcTitle/signaturePad/fcTable/tableForm` 由 designer 包注册在它自己的 formCreate 实例上——#59 需自行注册（深引组件或薄封装），不要从 designer 根入口 import（会带入 codemirror/vuedraggable 等设计器依赖）。
- **事件**：designer EventConfig 产出的 `on` 是 `$FNX:function name($inject){...}`；核心 `loadFn` 解析 `on/props/deep`，`loadCtrl` 解析 `control[].handle`；官方 `$inject={api,self,args}`，LingCraft 需统一注入 `{api(表单动作 API), ctx, self, args}`（#59 包装）。
- **control**：原生语义是 `control: [{rule:[字段名], condition, value, method, handle?}]`（`condition` 33 种内置）；`handle` 可为 `$FNX:` 函数；v2 的 15 运算符/and-or 由转换器映射，配置 UI 保留 LingCraft 条件行面板。
- **v2 已有但不迁移的自研**：`designerConfig` 中 `showControl/showCustomProps/showEventForm/showStyleForm/showFormConfig` 为 false 且 `showPropsForm/showValidateForm/showBaseForm` 为 true 是 v2 混合外壳的配置，#58 应整体切到原生界面并替换自研右侧面板。
- **工具栏**：v2 自研工具栏含返回/表单名称/表名/表单设置/导出 JSON/导入 JSON/保存，切换到原生后表单名称/表名/保存/返回仍需要宿主壳承载（原生顶部工具栏有保存/预览/清空/撤销重做与 JSON 模块）。
- **表单按钮**：v3 已移除 `button-manage` 与菜单按钮配置，`/api/buttons/catalog` 仅作按钮定义只读目录（#66 已移除旧列表/管理接口并清理无引用旧自定义按钮）；新按钮走「标准动作 + 内联自定义按钮」，勿再新增对 `sys_button` 的写依赖。
- **旧记录安全**：任何新值归一化（upload、dateRange、tree/cascader、tableForm）都要保证服务端最终落库为旧格式，避免旧视图/导出/脚本读取破坏。

### 6.2 遗留风险

- **双份实现漂移**：`form-schema.ts`（前端规整）与 `server/app/module/form/lib/schema.ts`（后端校验）存在镜像校验；rule 契约落地后应尽量单一来源（服务端为准），前端仅做提示（#57 关注）。
- **自定义组件与 form-create 的集成复杂度**：业务/图表/展示/容器组件都要变成 form-create 自定义组件；容器类（`lcStepForm`/`lcDialog`/`lcDrawer`、折叠/页签）在非激活/关闭状态下的字段挂载与校验若处理不当会出现「隐藏字段不校验/不提交」，需 E2E 覆盖（#59/#62）。
- **富文本与 HTML 的 XSS 面**：`fcEditor` 换 wangEditor 后 HTML 结构更复杂，DOMPurify 白名单需回归；官方 `html` 直出 innerHTML 必须清洗（#59/#62）。
- **已有普通用户流程脚本/按钮迁移**：旧 `sys_button` 自定义按钮 script、表单 `settings.events` 与字段 `events` 的脚本体包装若不完整会破坏存量表单行为，需迁移用例（#57/#62）。
- **`FcTdtMapPicker` 有 Key 路径**与 vxe 双主题为历史未实测/未完善项，若 #62 不补测/不增强，须在已知取舍与已知限制中明示。
- **`form-create-parity.md` 退役**：历史文档不再更新；后续如发现 v2 口径与本清单冲突，以本清单 + 实际代码为准（并在 #62 收口时同步 README/implementation-status）。


