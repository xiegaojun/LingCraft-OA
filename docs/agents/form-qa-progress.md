# 表单设计器全组件手工测试 — 进度与续跑手记

> 供新会话直接接续；主报告见 `docs/agents/form-qa-report.md`，截图在 `.screenshots/form-qa/`。
> 环境：`http://127.0.0.1:5173/`，admin/123456；浏览器使用 CodeBuddy 内置浏览器（`viewId: a0f87c`，视口 1999×1259）。
> 用户要求：每个组件每项配置都测；给「正确/好用/有用」结论 + 改进建议供确认；组件定义（设计器规则/属性项）是否完整实现；截图/报告为证据；不跑 e2e；测试数据保留。

## 已建立的测试数据（保留）

- 表单「QA-基础组件」id=2（表 `lc_form_2`），菜单「QA-基础组件」id=16，记录 id=1；视图「QA-基础组件视图」id=2，菜单 id=17（用于编辑态回显验证）
- 表单「QA-布局与模板」id=3（表 `lc_form_3`），菜单 id=18，记录 id=1
- 进行中：表单设计器「新建表单」标签页，表单名称已填「QA-辅助与展示」，已加入 24 个组件（辅助 9 + 展示 14 + 单行文本），**未保存成功**

## 证据截图

`.screenshots/form-qa/`：001~008（基础组件链路）、009（布局与模板运行时首屏）。保存方式：`node .screenshots/form-qa/save-shot.mjs <CDP captureScreenshot 的 json 路径> <名字.png>`；CDP `Page.captureScreenshot` 返回的大响应会写到 `C:\Users\谢高帅\AppData\Roaming\CodeBuddy CN\browser-automation\Page.captureScreenshot-*.json`。

## 高效操作手法（CodeBuddy 内置浏览器）

- 调色板 `_fc-l-item` 不在无障碍树里：用 `BrowserCDP Runtime.evaluate` 按 `textContent.trim()===label` 找元素，依次 dispatch `pointerdown/mousedown/pointerup/mouseup/click`（`bubbles:true, clientX/Y=中心`）即可「点击添加」组件（已验证 105 项全部可点）。
- 容器/展示节点选中：点击画布 `.lc-dp-node`（或 `.fc-form-title`）同套事件序列；删除点该节点内 `.icon-delete`（同套事件序列）。`._fd-drag-box` 直接子元素即画布组件节点。
- 保存按钮：`[...document.querySelectorAll('button')].find(b=>b.offsetParent && b.textContent.trim()==='保存' && b.closest('.app-window-body'))` 同套事件序列点击。
- 菜单快捷创建（测试脚手架，非被测功能）：页面内 `fetch('/api/menus',{method:'POST',headers:{Authorization:'Bearer '+localStorage.getItem('lingcraft_oa_token'),'Content-Type':'application/json'},body:JSON.stringify({name,icon:'🧪',iconType:'text',sort,target:String(formId),contentType:'form'})})`；创建后 `BrowserNavigate http://127.0.0.1:5173/desktop` 刷新桌面，`BrowserClick` 双击对应桌面图标。
- 表单名称输入：`input[placeholder="表单名称"]` 用原生 value setter + `input`/`change` 事件即可写入 v-model。
- 运行时表单保存：同样用按钮文字「保存」dispatch；用 `BrowserNetwork action=list/detail` 读 `POST /api/forms/<id>/records` 响应核对保存字段。
- 编辑态回显：建视图 + 菜单（contentType:'view'，target:视图id），打开桌面菜单 → 行「编辑」。
- 注意：设计器左侧 JSON 模块的 CodeMirror `setValue` 不会回写规则（会被重置），别用它可以改规则；右侧属性面板对部分新 prop 的修改也疑似未进 rule（见 D4）。

## 已完成批次与发现

### 批次 1 基础组件 22 项 — 完成（详见主报告）
- D1 默认「级联选择」选项嵌套超 6 层，直接保存 400；需手动把「选项数据」切 JSON 数据精简后才行。
- D2 手写签名编辑态画布不回显（缩略图有，canvas 空白；watch 仅清空不重绘）。
- S1 富文本设计态 wangEditor vs 运行时 contenteditable，功能不一致。
- S2 左右面板互斥收起。
- 其他 20 项设计/运行时/保存/回显均一致。

### 批次 3 子表单/布局/布局扩展/模板 18 项 — 基本完成（表单 id=3，菜单 18）
- 运行时渲染：分组、选项卡、折叠面板、卡片、间距、弹性布局、等分弹性布局、布局单元、行内表单、三列/四列/4×3 表格布局、中文大写金额（零元整）、时长（0秒）均能渲染；折叠面板可展开；单行文本可填、保存记录成功。
- 观感问题：空「分组」渲染成左上 40px 小方块；空「卡片」塌成细条；空网格仅细线，几乎不可见（可用性一般）。
- **D3 默认空容器无法保存**：默认「子表单」无子字段（400 子表单「子表单」至少需要一个子字段）；默认「表格表单」列 rule 为空（400 表格表单第 1 列至少需要一个子字段）；默认「表格布局」无单元格（400 表格布局至少需要一个单元格）。三者拖入后直接保存都会失败，设计器无引导。当前表单中三者均已删除才保存成功。
- 另外：仅含布局/展示节点、无任何字段时保存报「请至少添加一个字段」，需加一个真实字段。
- 尚未做的：给子表单/表格表单/表格布局配置子元素后再验证（可用拖拽或后续用 `_fc-r` 子字段配置验证；`lcSubFieldsConfig` 只挂在嵌套表格表单规则上，官方 group/tableForm 没有）。
- 共有 15 个节点保存后的 layout 派生正常（group/grid/tabs/space/card/collapse/flex/flex2/cell/inlineForm/table…）。

### 批次 4 辅助 9 + 展示 14（23 项）— 进行中
- 已全部加入设计器「QA-辅助与展示」草稿；设计器默认规则快照已取到（elAlert/elButton/elButtonGroup/fcTitle/html/elDivider/elTag/elImage/lcStatistic/lcLink/lcTooltip/lcWatermark/lcAvatar/lcDescriptions/lcParagraph/lcMarkdown/lcBarcode/lcQrcode/lcAudio/lcVideo/lcIframe/lcDropdown/div/input）。
- **D4 默认音视频/iframe 无法保存**：lcAudio/lcVideo/lcIframe 默认 props 无 `src`，保存报 400「音频地址不合法，需为 http(s) 地址或站内路径」；在右侧面板填「音频地址/视频地址/内嵌页面地址」后保存仍报同样错误（rule.props 里仍无 src，疑似属性面板新键未写回规则）。**待复核视频/iframe 是否同样**。
- 当前卡点：正在用 CDP 删除索引 19~21 三个媒体节点时脚本报错（`._fd-drag-box` 取不到——可能因左侧 JSON/组件切换后 DOM 结构变化或窗口状态变化）。下一步：用 `BrowserTakeScreenshot` 看当前界面，重新定位 `._fd-drag-box`（可能需先切回组件模块或展开窗口），删除音频/视频/内嵌页面三节点后保存「QA-辅助与展示」，再用菜单+运行时核对 21 项（9 辅助 + 12 展示）+ 保存/交互/观感。

## 剩余任务清单

1. 批次 4：收尾并测试运行时（含 elAlert/elButton/elButtonGroup/文字/标题/HTML/分割线/标签/图片 + 展示 12 项：统计数值/链接/文字提示/水印/头像/描述列表/段落/Markdown/条形码/二维码/下拉菜单 等；音频/视频/内嵌页面需单独绕过默认/属性问题再验运行时）。
2. 批次 5：业务组件 8（用户/部门/角色选择器、关联表单、流水号、隐藏域、审批记录、按钮）+ 高级表单 10（提及输入、分段选择、省市区选择、天地图选点、编号生成、展示值、分步表单、嵌套表格表单、嵌套子表表单、无限行表格表单）+ 数据/表格 3（数据表格、VXE 数据表格、弹窗选择）。注意需要先在系统里准备用户/部门/角色/关联表单等数据；省市区可选默认数据；天地图需 key/外网可能受限；数据表格/VXE/弹窗选择需先有数据源。
3. 批次 6：图表 10（CHART_TYPES）+ Mermaid 9（MERMAID_DIAGRAM_TYPES）+ 弹层 2（弹窗/抽屉），从 `web/src/views/form/chart-config.ts` 与 designer-rules 读取类型名。
4. 批次 7：组件级配置矩阵：默认值、原生属性（禁用/只读/最大长度/占位/可清空等）、校验规则（required + validate 类型）、样式（ID/Class/自定义 CSS）、事件（on）、LingCraft 扩展（隐藏字段、计算公式、组件联动 可视化/JSON、子表单列配置、带出字段、目标表单、流水号前缀等）、公式弹窗、子字段配置。
5. 批次 8：表单级配置矩阵：原生 option（labelPosition/labelWidth/size/hideRequiredAsterisk/显示校验错误/行内校验）、草稿开关、提交/重置按钮显隐与文案、按钮配置（标准按钮改名/图标/显隐/排序、内联自定义按钮+事件）、onSubmit/onReset 事件脚本、流程绑定、字段演进、JSON 导入导出、工具栏（保存/预览/清空/撤销重做）。
6. 更新 `docs/agents/form-qa-report.md` 汇总全部结论、定义完整性评估、缺陷与改进建议；最后收尾测试数据清理策略（用户已确认保留）。

## 当前页面状态（切换会话后先确认）

- 已登录 admin；桌面可能有多窗口（表单设计最小化/还原、运行时窗口）；当前活动标签页应为「表单设计 → 新建表单（QA-辅助与展示）」或编辑器。
- 下一步先 `BrowserSnapshot`（或 screenshot）确认界面，再按上面方法收尾批次 4。
