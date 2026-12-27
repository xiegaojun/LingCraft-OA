## [18:12] - [功能实现]: 流程设计器连线配色/滚轮缩放、审批备注迁移至审批出线、表单审批记录宽度自适应

- **文件**: `web/src/views/flow/FlowDesigner.vue`, `web/src/styles/desktop.css`, `server/app/module/flow/lib/flow-schema.ts`, `server/app/module/flow/service/FlowEngineService.ts`, `web/src/components/flow/FlowDetailDrawer.vue`, `web/src/views/form/FormRuntimeView.vue`, `web/src/views/form/ApprovalRecordPanel.vue`, `web/src/views/form/runtime-rules.ts`, `web/src/views/form/designer-rules.ts`, `web/src/types/api.ts`, `README.md`, `docs/adr/0013-flow-dsl-v3-edge-buttons.md`, 以及 4 个 Seam A / 4 个 Seam B 测试文件
- **决策**: 连线颜色存 `edge.color`（`#RRGGBB`，仅设计器画布与箭头生效），色板取自新增 `--lc-flow-edge-preset-*` 深浅双主题令牌；滚轮缩放范围 0.5–2.0；审批备注从节点 `commentEnabled` 迁至 `button.commentEnabled`，保存/提交时旧节点开关自动下发到该节点全部审批出线并移除节点旧字段，在途实例快照缺按钮级字段时回退节点级字段；表单 `lcApprovalRecord` 根元素 `width:100%; flex:1 1 100%` 修复 form-create `.fc-form-row` flex 子项收缩问题。
- **验证**: `pnpm format:check && pnpm lint && pnpm typecheck` 全通过；`pnpm test:flows` 15 文件 71 用例全通过；`pnpm exec playwright test --config e2e/playwright.config.ts` 相关 4 个 spec 13 用例全通过；实测表单审批记录宽度由 107px 变为与父行同宽 924px。

## [18:20] - [文档同步]: 术语表与交接状态对齐审批出线新模型

- **文件**: `GLOSSARY.md`, `docs/agents/implementation-status.md`
- **决策**: 修订 `审批节点`/`连线`/`审批备注` 定义并新增 `审批出线` 术语（不含实现细节）；「连线颜色」属设计器表现配置不进术语表；沿用 ADR-0013 实施备注不另起 ADR；交接状态追加本次变更记录，#89「关闭备注时服务端是否拒绝带 comment」保持未决。
- **验证**: `pnpm format:check && pnpm lint` 全通过。
