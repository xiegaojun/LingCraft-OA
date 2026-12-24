# 子票 3：流程设计器去「连线」模式按钮、键盘 Delete/Backspace 删除与画布连线/拖拽体验

Part of v4 总 Spec（`docs/specs/v4/00-spec.md` 第 12 条）。依赖子票 2 合并（审批人/抄送人已改为远程虚拟选择，消除 1.2 万 `<el-option>` 导致的 ~58 秒主线程卡死）。必读：ADR-0013、`GLOSSARY.md`（流程/审批节点/连线/审批按钮）、`CODING_STANDARDS.md`、`web/src/views/flow/FlowDesigner.vue`。

## 范围与验收

1. **移除左侧「连线」模式工具**：
   - 删除 `FlowDesigner.vue` 左侧调色板底部的「连线」分组标题与「连线 / 连线中…」切换按钮（`data-testid="flow-palette-edge"`）。
   - 清理 `edgeMode`、`toggleEdgeMode`、`handleEdgePick` 及 `node:click` 里专门服务点选连线模式的死分支（保留正常点击节点选中节点配置的功能）；清理 `palette-edge` 残留样式与文案。
   - 用户直接在界面上连线的方式：**LogicFlow 节点锚点拖拽连线**（从节点锚点拖到目标节点/锚点）。确保锚点在节点悬停/选中时清晰可见，开始节点仅 1 个连出锚点（或 1 条出线约束不变）、结束节点仅连入锚点、禁自环/重复连线等 DSL v3 规则保持不变。README 第 36 行「调色板含连线工具（依次点击起点终点）」相关描述同步更新为「从节点锚点直接拖拽连线」。
2. **键盘 Delete / Backspace 删除选中节点或连线**：
   - 支持键盘 `Delete` 与 `Backspace`（用户点名「删除按钮」，两者都支持更稳）删除当前选中元素，复用与现有「删除选中」按钮完全一致的 `deleteSelected()` 路径，保证 `selectedNode` / `selectedEdge`、右侧属性面板草稿状态同步清空，不产生悬挂引用。
   - 仅在流程设计器实例处于可见激活状态时响应（桌面窗口 `v-show` 隐藏的其他标签页/已切走窗口绝不能响应 Delete！检查 `rootEl`/`canvasRef` 是否可见或与 `document.activeElement` 关系；最稳妥是监听在组件根容器 `tabindex="0"` 上或 document 监听时校验事件目标位于当前可见设计器内且该设计器窗口为当前激活窗口）。
   - 焦点位于 `input`、`textarea`、`select`、`[contenteditable]` 或富文本/代码编辑器内部时**不拦截**（允许正常文本删字符）；拦截时 `event.preventDefault()` 阻止 Backspace 触发浏览器后退。
   - 删除行为语义：删审批节点连带其相连边一起删除（LogicFlow `deleteNode` 默认行为），不自动跨接重连；删连线即删除该出线对应的审批按钮；选中开始/结束节点时如被按删除也按统一逻辑删除，结构合法性（开始 1 出线、结束连入、每条路径可达结束等）继续由保存前本地校验 `validateFlow` 拦截并在顶部提示。若希望减少误删可对开始节点（仅一个起点时）保留确认提示或保持与按钮一致——本票按「与现有删除选中按钮完全一致」执行，不另起分叉规则。
   - 不依赖开启 LogicFlow 自带 keyboard（其默认只绑 Backspace 不绑 Delete，且 Mousetrap 作用域容易与输入框冲突）；用受控的组件级 `keydown` 处理即可。
3. **HTML5 调色板拖拽连线落点体验加固**：
   - `canvas-wrap` 的 `dragover` 除 `preventDefault` 外显式设置 `event.dataTransfer.dropEffect = 'move'`（在有自定义 MIME `application/x-lingcraft-flow-node` 时），`drop` 在处理合法拖拽类型时始终先 `event.preventDefault()` 再换算坐标（避免浏览器默认导航/打开文件行为）；`dragend` 做状态清理。节点放置坐标考虑画布缩放与平移换算正确（沿用 `lf.getPointByClient`），落点位置做网格适度取整美观（非必须，别引入 snapline 性能负担）。
   - 验收：Playwright 用真实鼠标移动模拟从左侧调色板 `dragstart` → `dragover` → `drop` 拖入「审批」节点（不要只用 `.click()`），断言画布出现新审批节点、右侧显示审批配置、下拉 option DOM 数 <300，主线程交互在 2 秒内完成（可用 `performance.now()` 包围拖拽动作在页面内计时断言）。
4. **测试与文档**：
   - Seam B 新增或扩展 `flow.spec.ts`：真实拖拽调色板添加审批节点、从节点锚点拖拽连线生成出线且线上显示按钮名（若创建连线后自动弹出/选中右侧连线配置，验证可改按钮名）、选中连线按 `Delete` 删除连线、选中审批节点按 `Delete`/`Backspace` 删除节点且相连边一并消失、输入节点名称时在输入框内按 Backspace 只删文字不删节点、隐藏/切走标签页时按 Delete 不误删后台画布元素。
   - 检查并更新所有引用了 `flow-palette-edge` 或「连线」模式按钮的既有 E2E（全仓 Grep `flow-palette-edge` 与 `连线中`），改为锚点拖拽 helper（在 `e2e/helpers.ts` 提供可复用的锚点连线 helper）。
   - 同步更新 `README.md` 流程设计器段落与 `docs/agents/implementation-status.md`（实施备注由编排者或本票按约定位置补记）。
