# Form-Create 复刻差异清单（v2）

> **已退役（v3）**：本清单自 v3 起退役，仅作 v2 历史记录保留；v3 组件口径、归属与验收基准见 [`docs/agents/component-audit.md`](./component-audit.md)（ADR-0012）。

对照基准：Form-Create 开源 v3 设计器（40 项）与 Pro 版（2026-12-18 调研快照，共 103 项 = 开源 40 项 + Pro 新增 63 项）。本清单以仓库**实际代码**为准，状态分三类：

- **已复刻**：组件/能力可在设计器拖入（或配置）、保存重开、运行时使用，语义与基准一致或仅有实现方式差异。
- **部分复刻**：可用但存在明确偏差（见「偏差/说明」列）。
- **未纳入**：不实现并说明理由。

实现入口：字段与布局规范化 `server/app/module/form/lib/schema.ts`、`display.ts`、`chart.ts`、`mermaid.ts`；设计器调色板与规则 `web/src/views/form/designer-rules.ts`、`form-schema.ts`；运行时 `web/src/views/form/Runtime*.vue`；看板 `web/src/views/dashboard/`。

## 1. 开源 v3（40 项）

### 1.1 基础字段（22 项）

| 组件（标识） | v2 字段类型 | 状态 | 偏差/说明 |
| --- | --- | --- | --- |
| 输入框 `input` | `input` | 已复刻 | VARCHAR(255) |
| 多行输入框 `textarea` | `textarea` | 已复刻 | TEXT |
| 密码输入框 `password` | `password` | 已复刻 | VARCHAR(255) |
| 计数器 `inputNumber` | `number` | 已复刻 | DECIMAL(18,4) |
| 单选框 `radio` | `radio` | 已复刻 | VARCHAR(64) |
| 多选框 `checkbox` | `checkbox` | 已复刻 | JSON |
| 选择器 `select` | `select`（另有 `multiSelect` 变体） | 已复刻 | 下拉多选为 v1 自有变体 |
| 开关 `switch` | `switch` | 已复刻 | TINYINT(1) |
| 评分 `rate` | `rate` | 已复刻 | DECIMAL(6,2) |
| 时间 `timePicker` | `time` | 已复刻 | TIME |
| 时间区间 `timeRange` | `timeRange` | 已复刻 | JSON |
| 滑块 `slider` | `slider` | 已复刻 | DECIMAL(18,4) |
| 日期 `datePicker` | `date`（另有 `datetime` 变体） | 已复刻 | 日期时间为 v1 自有变体 |
| 日期区间 `dateRange` | `dateRange` | 已复刻 | JSON，起止有序校验 |
| 颜色选择 `colorPicker` | `colorPicker` | 已复刻 | `#RRGGBB` |
| 级联选择 `cascader` | `cascader` | 已复刻 | JSON |
| 上传 `upload` | `upload` | 已复刻 | `{id,name,url}[]`，入文件域「业务文件」日期目录 |
| 穿梭框 `elTransfer` | `transfer` | 已复刻 | JSON |
| 树形控件 `tree` | `tree` | 已复刻 | JSON |
| 树形选择 `elTreeSelect` | `treeSelect` | 已复刻 | VARCHAR(64) |
| 富文本框 `fcEditor` | `richText` | 部分复刻 | 运行时为简易 contenteditable 编辑（非 wangEditor），回显统一 HTML 清洗；MEDIUMTEXT |
| 手写签名 `signaturePad` | `signaturePad` | 已复刻 | canvas 绘制保存 PNG data URL；MEDIUMTEXT |

### 1.2 子表单（3 项）

| 组件（标识） | v2 实现 | 状态 | 偏差/说明 |
| --- | --- | --- | --- |
| 子表单 `group` | `subform` 字段 | 已复刻 | 单列 JSON 数组，不可嵌套，不参与视图/看板/流程条件（ADR-0008） |
| 分组 `subForm` | `group` 布局节点 | 已复刻 | 设计器「分组」（`lcGroup`）归一化为带标题 `group` 容器，不建列 |
| 表格表单 `tableForm` | `tableForm` 字段 | 部分复刻 | 与 Pro 表格表单族共用我方自定 schema（`subFields` + `rowConfig`，JSON 行数组），非 Form-Create JSON 字段级兼容 |

### 1.3 布局（6 项）

| 组件（标识） | v2 实现 | 状态 | 偏差/说明 |
| --- | --- | --- | --- |
| 栅格布局 `fcRow`（含 `col`） | `grid` 节点（`cols` 1-6 + `cells`） | 已复刻 | `col` 为分栏列，不单独暴露；列宽不支持逐列 span 配置 |
| 表格布局 `fcTable` | `table` 节点（`lcTable`，`cols` + 顺序单元格） | 部分复刻 | 按列数渲染的简单网格，不支持 `colspan`/`rowspan` |
| 标签页 `elTabs` | `tabs` 节点 | 已复刻 | 标签页标题 + 子节点 |
| 间距 `space` | `space` 节点 | 已复刻 | 高度 0-200 |
| 卡片 `elCard` | `group` 节点（带标题） | 已复刻 | 与分组共用 `group` 容器 |
| 折叠面板 `elCollapse` | `collapse` 节点 | 已复刻 | 1-20 个面板 |

### 1.4 辅助（9 项）

| 组件（标识） | v2 实现 | 状态 | 偏差/说明 |
| --- | --- | --- | --- |
| 按钮 `elButton` | `auxButton` 节点 | 已复刻 | 点击执行 `events.click` 用户脚本 |
| 按钮组 `elButtonGroup` | `auxButtonGroup` 节点 | 已复刻 | 1-10 个按钮 |
| 提示 `elAlert` | `alert` 节点 | 已复刻 | 类型 success/info/warning/error |
| 分割线 `elDivider` | `divider` 节点 | 已复刻 | 可选文本 |
| 文字 `text` | `text` 节点 | 已复刻 | ≤2000 字符 |
| 标题 `fcTitle` | `title` 节点 | 已复刻 | 级别 2-5 |
| HTML `html` | `html` 节点 | 已复刻 | 运行时清洗 script/事件属性/`javascript:` 后渲染 |
| 标签 `elTag` | `tag` 节点 | 已复刻 | 类型 primary/success/info/warning/danger |
| 图片 `elImage` | `image` 节点 | 已复刻 | `src` 限 http(s)/站内路径/data:image；不建业务列 |

## 2. 开源组件/表单配置

| 配置/能力 | 状态 | 实现与偏差 |
| --- | --- | --- |
| 字段基础配置（标签、列名、必填、默认值、占位、选项） | 已复刻 | v1 起支持，后端逐类校验 |
| 校验规则 `rules`（minLength/maxLength/pattern/custom） | 部分复刻 | 服务端保存时校验正则合法性并在写入记录时按字符串值执行；`custom` 仅支持正则表达式与提示，不支持自定义校验函数/异步校验 |
| 样式 `style`（id/className/style） | 部分复刻 | 支持 id、className 与安全行内样式；拒绝 `<>{}/expression/javascript:/url(` 等危险内容 |
| 自定义 props `props` | 部分复刻 | 仅字符串/数字/布尔标量值，拒绝保留属性；不支持对象/数组/函数 |
| 组件联动 `control`（显隐/禁用） | 部分复刻 | 支持 `show`/`disable` 条件组（`logic` 取 `and` 或 `or`，统一 15 种运算符、字段类型白名单）；未实现「必填条件」「数据联动写值」及嵌套条件组 |
| 计算公式 `computed` | 部分复刻 | 安全白名单求值器（不执行任意 JS），仅数值/文本类字段只读重算；函数清单见 README「表单设计器复刻（一）（#33）」，不含 Pro 50+ 全函数 |
| 组件事件 `events` | 部分复刻 | 字段支持 `change`/`click`，按钮/辅助按钮/下拉菜单项支持 `click`，经用户脚本执行器；未覆盖 Pro 全部事件类型 |
| 表单配置 `settings` | 部分复刻 | 标签位置/宽度、尺寸、隐藏必填星号、提交/重置按钮显隐与文案、合并保存与提交、绑定流程；未支持 Pro 全部表单配置项（如 labelSuffix/inlineMessage 等） |
| 表单事件 | 部分复刻 | 仅 `onSubmit`（保存成功后）与 `onReset`（重置后），防重入；不支持 onCreated/onMounted/onBeforeUnmount/onReload/onChange/beforeSubmit/beforeFetch 等全套事件 |
| 公式/条件表达式（安全白名单） | 已复刻 | `server/app/module/form/lib/formula.ts` 语法/函数校验 + `web/src/utils/formula.ts` 求值；未知函数或语法错误保存 400 |
| JSON 导入导出 | 已复刻 | 设计器 JSON（`designerRules`）与规范化 schema（`fields`+`layout`）导出/下载/导入往返 |
| 15 种条件运算符统一语义 | 已复刻 | `server/app/lib/condition_value.ts` 共享；视图/看板/流程条件/组件联动共用，按字段类型白名单规范化 |

## 3. Pro 新增组件（63 项）

> `elImage` 在 Pro 文档中同时列出，但其归属开源辅助组件，已计入第 1 节，不重复计数。

### 3.1 高级表单与基础（14 项）

| 组件（标识） | v2 字段类型/节点 | 状态 | 偏差/说明 |
| --- | --- | --- | --- |
| 提及输入 `elMention` | `mention` | 已复刻 | VARCHAR(255)，`options` 为 @ 候选、`props.prefix` 触发字符 |
| 分段控制器 `elSegmented` | `segmented` | 已复刻 | VARCHAR(64)，选项类必填 `options` |
| 省市区选择器 `fcCity` | `city` | 已复刻 | JSON 行政区划代码数组（1-3 级），内置 `china-area-data` 静态数据 |
| 编号生成/唯一值 `fcId` | `autoId` | 已复刻 | VARCHAR(64)，新增自动生成唯一编号并只读展示 |
| 计算公式/展示值 `fcValue` | `value` 布局节点 | 部分复刻 | 只读展示目标字段当前值（选项文本/省市区名称/数组连接），不嵌入任意宿主组件/公式 |
| 位置选择器 `FcTdtMapPicker` | `tdtMap` | 部分复刻 | 值 `{lng,lat,address?}`；未配置天地图 Key 显示禁用占位；**有 Key 选点路径已实现但未实测**（E2E 仅覆盖无 Key 占位） |
| 分步表单 `stepForm` | `steps` 布局节点 | 已复刻 | 自定 schema，1-10 步；仅渲染当前步，「下一步」先校验当前步，最后一步提交 |
| 表格表单 `tableFormPro` | `tableFormPro` | 部分复刻 | 自定 `rowConfig`：额外支持最大行数（1-200，空/0 不限）与行复制 |
| 嵌套表单 `nestedTableForm` | `nestedTableForm` | 部分复刻 | 自定 `nestedRows`/`nestedSubFields`，主表行下方逐行内嵌，仅一层嵌套 |
| 子表格表单 `nestedSubTableForm` | `nestedSubTableForm` | 部分复刻 | 自定 schema，主表行卡片内直接内嵌嵌套子表，仅一层嵌套 |
| 无限级表单 `infiniteTableForm` | `infiniteTableForm` | 部分复刻 | 编辑最后一行自动追加空白行，保存时去除末尾空白追加行 |
| 数据表格 `dataTable` | `dataTable` | 部分复刻 | Element Plus 表格；自定 `tableConfig`（列/静态行或 GET `fetchUrl`/前端分页/选择/排序），非 Pro 原 schema；最多 500 行、树表 5 层 |
| Vxe 数据表格 `fcVxeDataTable` | `vxeTable` | 部分复刻 | vxe-table + vxe-pc-ui；自定 `tableConfig` + 树表；沿用 vxe 默认样式，未做双主题深度重皮肤 |
| 子表单选择器 `fcDataSelect` | `dataSelect` | 部分复刻 | 弹窗选择（搜索、单选/多选、回显）；选项来自字段 `options`（值键=value、显示键=label），不直接查询子表单/业务数据源 |

### 3.2 布局与弹层（8 项）

| 组件（标识） | v2 节点 | 状态 | 偏差/说明 |
| --- | --- | --- | --- |
| 格子 `col` | `grid` 的列 | 部分复刻 | 作为分栏 `fcRow` 的列归一化为 `grid.cells`，不单独暴露 `col` 组件；不支持逐列 span 配置 |
| 弹性盒子 `fcFlex` | `flex` | 部分复刻 | 自定 schema：direction/justify/align/wrap/gap（0-64），不支持 Pro 全部子项属性 |
| 等分弹性布局 `fcFlex2` | `flex2` | 部分复刻 | 自定 schema：按列数（1-6）等分宽度自动换行 + gap |
| 格子 `fcCell` | `cell` | 部分复刻 | 自定 schema：24 栅格占比（span 1-24） |
| 内联布局 `fcInlineForm` | `inlineForm` | 部分复刻 | 自定 schema：子节点同行排列自动换行 + gap |
| 描述列表 `elDescriptions` | `descriptions` 展示节点 | 已复刻 | title/columns 1-4/border/items 1-30 |
| 弹出框 `fcDialog` | `dialog` 布局节点 | 部分复刻 | 自定 schema：title + children；运行时按钮打开弹窗编辑，字段值随主表单保存（非独立弹窗表单、无 footer 配置） |
| 抽屉 `fcDrawer` | `drawer` 布局节点 | 部分复刻 | 同 `fcDialog`，以抽屉呈现 |

### 3.3 展示/辅助（17 项）

| 组件（标识） | v2 节点 | 状态 | 偏差/说明 |
| --- | --- | --- | --- |
| 下拉菜单 `fcDropdown` | `dropdown` | 已复刻 | 按钮样式/触发方式/1-20 项；菜单项点击可执行用户脚本 |
| 段落 `paragraph` | `paragraph` | 已复刻 | ≤2000 字符，保留换行，可对齐 |
| 统计栏 `elStatistic` | `statistic` | 已复刻 | 千分位与小数位格式化，可选前后缀 |
| 链接 `elLink` | `link` | 已复刻 | http(s) 或站内绝对路径；外链新窗口 + `noopener noreferrer` |
| 文字提示 `elTooltip` | `tooltip` | 已复刻 | placement/effect |
| 水印 `elWatermark` | `watermark` | 已复刻 | 字号/透明度/旋转/间距/高度，字体色取 `--lc-text` |
| 音频播放器 `audioBox` | `audio` | 已复刻 | `<audio controls>`；仅校验直链协议，不校验资源可达性 |
| 视频播放器 `videoBox` | `video` | 已复刻 | `<video controls>`；仅校验直链协议，不校验资源可达性 |
| 头像框 `elAvatar` | `avatar` | 已复刻 | 图片或文字，圆形/方形，尺寸 16-160 |
| 条形码 `barCodeBox` | `barcode` | 已复刻 | JsBarcode；CODE128/CODE39/EAN13，非法内容错误态不崩溃 |
| 内嵌网页 `iframeBox` | `iframe` | 已复刻 | 仅允许 `http://`/`https://` 绝对地址；不检测目标站点是否允许嵌入 |
| 二维码 `qrCodeBox` | `qrcode` | 已复刻 | qrcode 生成 data URL，主题切换重生成 |
| Markdown `markdown` | `markdown` | 已复刻 | `marked` 解析 + DOMPurify 清洗防 XSS |
| 插槽组件 `fcSlot` | — | 未纳入 | 依赖宿主插槽代码注入 |
| 动态区域 `fcJson` | — | 未纳入 | 依赖宿主字段/动态区域配置，无对应宿主能力 |
| 动态 Vue 组件 `fcDynamicRender` | — | 未纳入 | 依赖宿主组件注册与代码注入 |
| 表单项 `elFormItem` | — | 未纳入 | Pro 内部/插槽型表单项容器，依赖宿主表单封装 |

### 3.4 图表（19 项）

| 组件（标识） | v2 节点 | 状态 | 偏差/说明 |
| --- | --- | --- | --- |
| 折线图 `lineChart` | `chart`（chartType `line`） | 部分复刻 | ECharts；表单内数据源为**静态 JSON**，未接表单聚合/数据源；看板侧支持表单聚合 |
| 面积图 `areaChart` | `area` | 部分复刻 | 同上；支持 smooth |
| 柱状图 `barChart` | `bar` | 部分复刻 | 同上 |
| 条形图 `stripeChart` | `stripe` | 部分复刻 | 同上（横向条形） |
| 饼图 `pieChart` | `pie` | 部分复刻 | 同上；支持 doughnut 环形开关 |
| 漏斗图 `funnelChart` | `funnel` | 部分复刻 | 同上 |
| 仪表盘 `gaugeChart` | `gauge` | 部分复刻 | 同上（静态 `value/name/max`） |
| 雷达图 `radarChart` | `radar` | 部分复刻 | 同上 |
| 散点图 `scatterChart` | `scatter` | 部分复刻 | 同上 |
| 自定义图表 `customChart` | `custom` | 部分复刻 | 直接配置 ECharts option JSON（≤20000 字符、禁原型污染键），未指定 color 时用主题调色板；数据源同静态配置 |
| 流程图 `flowDiagram` | `mermaid`（diagramType `flowDiagram`） | 已复刻 | Mermaid 源码 + config + 主题；`securityLevel: 'strict'`、动态加载、非法源码错误态 |
| 时序图 `sequenceDiagram` | `sequenceDiagram` | 已复刻 | 同上 |
| 类图 `classDiagram` | `classDiagram` | 已复刻 | 同上 |
| 状态图 `stateDiagram` | `stateDiagram` | 已复刻 | 同上 |
| 象限图 `quadrantDiagram` | `quadrantDiagram` | 已复刻 | 同上 |
| 思维导图 `mindmapDiagram` | `mindmapDiagram` | 已复刻 | 同上 |
| 时间线图 `timelineDiagram` | `timelineDiagram` | 已复刻 | 同上 |
| 数据包图 `packetDiagram` | `packetDiagram` | 已复刻 | 同上 |
| 看板图 `kanbanDiagram` | `kanbanDiagram` | 已复刻 | 同上 |

说明：图表为展示类布局节点，不建业务列、不入记录入参；共享适配器 `chart-adapter.ts` / `chart-options.ts` / `mermaid-adapter.ts` 同时供看板使用；主题调色板经 `readChartPalette()` 随主题切换重绘。

### 3.5 模板（5 项）

| 模板（标识） | v2 实现 | 状态 | 偏差/说明 |
| --- | --- | --- | --- |
| 三列栅格 `col3` | 生成 3 列 `grid` | 已复刻 | 空列布局，可继续向列内拖入字段 |
| 四列栅格 `col4` | 生成 4 列 `grid` | 已复刻 | 同上 |
| 四行三列表格 `table43` | 生成 `table`（4 列 × 12 个单元） | 已复刻 | 4 列 × 3 行表格布局模板 |
| 金额 `chineseAmount` | `chineseAmount` 展示节点 | 部分复刻 | 自定 schema：静态金额或按来源字段金额换算人民币大写；非 Pro 模板语义 |
| 时长 `duration` | `duration` 展示节点 | 部分复刻 | 自定 schema：静态秒数或按来源字段换算天/时/分/秒；非 Pro 模板语义 |

## 4. Pro 整站能力（不整体照搬）

| 能力/配置 | 处理 | 说明 |
| --- | --- | --- |
| 组件/表单事件脚本 | 按需实现（部分复刻） | 字段 change/click、按钮/菜单项 click、表单 onSubmit/onReset；`api`/`ctx` 动作 API 见 README；其余 Pro 事件类型未纳入 |
| 公式计算 + 逻辑条件 + 组件联动 | 按需实现（部分复刻） | 白名单公式求值器 + `control` 显隐/禁用联动（15 运算符）；「必填条件」「数据联动写值」未纳入 |
| 动作 API（表单/视图运行时） | 已复刻 | `getValues/getValue/setValue/submit/saveDraft/reset/openForm/openView/callApi/message/confirm` 等（README「用户脚本执行器与按钮业务组件/组件事件」） |
| 数据源/变量系统（全局数据源、全局变量、变量绑定、远程数据源 fetch） | 未纳入 | 不整体照搬；由表单/视图数据源、选项接口与 `callApi` 按需承担 |
| 可视化事件流编辑器 | 未纳入 | 事件以 JS 脚本配置（ADR-0010） |
| 表单列表/模块管理/角色与权限/主题体系（多主题）/多语言/移动端与 Vant/多端自适应 | 未纳入 | 由本平台既有应用管理、表单设计、角色权限、双主题（ADR-0006）、设置等承担 |
| AI 表单助理、阅读模式、预览、打印、表单操作记录与撤销重做、导入表单模板、字段列表、组件模板保存、自定义组件扩展/SFC、导出 SQL/Vue 组件、数据库表设计 | 未纳入 | 不属本次复刻范围 |

## 5. 外部依赖与配置

| 依赖/配置 | 用途 | 说明 |
| --- | --- | --- |
| `vxe-table` + `vxe-pc-ui` | `fcVxeDataTable` 表格 | `main.ts` 中 `app.use` 挂载；沿用默认样式，未做双主题深度重皮肤 |
| `china-area-data` | `fcCity` 省市区静态数据 | 值保存为 1-3 级 6 位行政区划代码数组 |
| 天地图 Key | `FcTdtMapPicker`（`tdtMap`） | 环境变量 `VITE_TIANDITU_KEY` 或浏览器本地 `localStorage.setItem('lingcraft_tdt_key', '<key>')`（环境变量优先）；**未配置时显示禁用占位提示，不阻塞其它组件**；有 Key 选点路径已实现但未实测 |
| `mermaid` | 9 种 Mermaid 图表（表单 + 看板） | 按需动态 `import()`；固定 `securityLevel: 'strict'`、`suppressErrorRendering: true` |
| `marked` + `dompurify` | Markdown 展示节点 | 解析后 DOMPurify 清洗再渲染 |
| `qrcode` | `qrCodeBox` 二维码 | 生成 data URL，主题切换重生成 |
| `jsbarcode` | `barCodeBox` 条形码 | 渲染 SVG，非法内容错误态 |
| `echarts`（既有） | 表单图表与看板 | 共享 `chart-adapter.ts` / `chart-options.ts`，主题令牌取色 |

## 6. 汇总

| 口径 | 已复刻 | 部分复刻 | 未纳入 | 合计 |
| --- | --- | --- | --- | --- |
| 开源 v3（基础 22 / 子表单 3 / 布局 6 / 辅助 9） | 37 | 3（`richText`、`tableForm`、`fcTable`） | 0 | 40 |
| Pro 新增（高级表单与基础 14 / 布局弹层 8 / 展示辅助 17 / 图表 19 / 模板 5） | 31 | 28 | 4（`fcSlot`、`fcJson`、`fcDynamicRender`、`elFormItem`） | 63 |
| 合计 | 68 | 31 | 4 | 103 |

主要偏差：表格表单族自定 schema、表单内图表静态 JSON 数据源、`lcTable` 简单网格不支持 `colspan`/`rowspan`、`richText` 简化编辑、`custom` 校验规则仅正则、`vxeTable` 未深度双主题、`fcDataSelect` 基于字段选项、`FcTdtMapPicker` 有 Key 路径未实测、Pro 整站能力不整体照搬。
