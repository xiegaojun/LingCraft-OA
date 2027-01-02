# Implementation status & handoff

LingCraft-OA 的 `/implement-spec` 收尾交接（更新于 2026-12-21；v3 收尾见下节）。LingCraft-OA v1 的 `/implement-spec` 收尾交接（更新于 2026-12-18）。
Spec：GitHub Issue #1；票：#2–#18（17 张，均为它的子 issue）**已全部实现、合并进集成分支并关闭**。
集成分支：`feat/lingcraft-oa-v1`（已推送 origin）。`main` 仍是 Initial commit，收尾时再合（`/pr` 或合入 `main`）。

## v8 实施（Spec #130：数据权限——用户/角色/部门开关与仅可见本人直接新建的业务数据）

- 规格与决策：Spec #130，子票 #131–#137；`GLOSSARY.md`（数据权限、流程参与人）、ADR-0028；基线提交 `2f24e7f`；已确认 UI 设计原型 `prototype/form-flow-design` → `docs/design/v8-data-permission/`（全部采用方案 B）。
- 子票与合并记录（隔离 worktree 并行实施、串行合并到本地 `feat/lingcraft-oa-v8`）：

| 票 | 内容 | 状态 / 合并提交 |
|---|---|---|
| #131 | 数据权限底座：用户/角色/部门开关字段、读写接口与生效判定 | 已合并 `ee25103` |
- #131 数据权限底座 合并提交 ee25103dbde567f1b612137001052fd6a6b20811（typecheck/lint/format/build、data-permission-config 14 例、users/roles/depts 回归）
| #132 | 组织架构：数据权限卡片（方案 B）与部门树标识 | 已合并 `fc0dc7b` |
- #132 组织架构数据权限卡片与部门树标识 合并提交 fc0dc7b63755d80e4c962f41597b0ee9af0eac17（方案 B；typecheck/lint/format/build、data-permission-org + org-user E2E 5 例）
| #133 | 角色管理：数据权限卡片（方案 B）与角色列表状态列 | 已合并 `80374a0` |
- #133 角色管理数据权限卡片与列表状态列 合并提交 80374a0b58a798ae5310437b58d6b88a37dfc585（方案 B；typecheck/lint/format/build、data-permission-role 2 + roles 1 + role-permission-tree 2 E2E）
| #134 | 用户管理：数据权限卡片（方案 B）与用户列表状态列 | 已合并 `b023df3` |
- #134 用户管理数据权限卡片与列表状态列 合并提交 b023df32bc2bd5bf5736c2f1f657f8f40c6aa7e4（方案 B；typecheck/lint/format/build、data-permission-user 2 + user-role-picker 2 + user-role-sort 3 E2E）
| #135 | 业务数据权限执行：表单记录、关联表单与流程参与人只读例外 | 已合并 `6dee856` |
- #135 业务数据权限执行（表单记录/关联表单/流程参与人只读例外） 合并提交 6dee856a200390804dbfd25aa6a3a4ffba795a80（typecheck/lint/format/build、data-permission-enforcement 7 例 + 表单/视图/流程/看板/回收站相关 Seam A 回归）
| #136 | 业务数据权限执行：视图运行时/导出过滤与跨三处开关 E2E 回归 | 已合并 `2e1cd6c` |
- #136 视图运行时/导出过滤与业务侧 E2E 回归 合并提交 2e1cd6c9e92331dd7af5ec9f1e61774f520453c1（typecheck/lint/format/build、data-permission-view 7 例 + data-permission-runtime 3 例 E2E + views 69 例）
| #137 | 数据权限收尾：README、版本号升级与全量回归 | 已合并 `4b32272` |
- #137 数据权限收尾（README/版本号 0.3.0/全量回归摘要） 合并提交 4b32272f1b8da8cae94f09ed5b65a40856004744（typecheck/lint/format/build、scripts 8 文件 71 例；Seam A 数据权限 29 例 + depts/users/roles/dashboards/views/forms/flows 回归；Seam B data-permission 9 例 + view/workbench 15 例）
- **v8 收尾验证（#137，基于集成分支 tip `2bb6f23` 含 #131–#136 合并；本票仅 README/版本号/全量校验，无产品代码改动）**：`pnpm typecheck`、`pnpm lint`（含 CSS 令牌 189 文件 1907 处与 deploy 文件检查）、`pnpm format:check`、`pnpm build` 全绿；根 `package.json` version 升至 `0.3.0`（`web/package.json`、`server/package.json` 未动）。Seam A：数据权限新增用例 4 文件 29 例全绿（`test/perm/data-permission-config` 14 + `data-permission-enforcement` 7 + `data-permission-view` 7、`test/bootstrap/data-permission-columns-migration` 1）；受影响既有回归全绿——`pnpm test:depts` 3 文件 20 例、`pnpm test:users` 7 文件 51 例、`pnpm test:roles` 8 文件 45 例、`pnpm test:dashboards` 6 文件 34 例、views 12 文件 69 例（分两批 42 + 27）、forms 相关 7 文件 38 例（form-records/form-draft/form-pickers/form-approval-record/form-business/form-list-sort/form-subform）、flows 相关 6 文件 32 例（flow-record-steps/flow-rounds/flow-cc/flow-drafts/flow-submit/flow-transfer-undo）。Seam B：`pnpm test:e2e data-permission` 9 例全绿（data-permission-org 2、data-permission-role 2、data-permission-user 2、data-permission-runtime 3），既有 `view.spec.ts` 3 例 + `workbench.spec.ts` 8 例全绿（同一命令按名称匹配另命中 form-canvas-preview 4 例，共 15 例通过）。README 已补齐 v8 数据权限用户文档（三处开关位置与方案 B 表现、生效规则、业务可见范围、流程参与人只读例外、豁免边界、接口字段 `dataPermission`/`dataPermissionRestricted`/`dataPermissionSources`、404 语义、测试入口）。已知取舍/低风险：无产品行为改动；`pnpm test:forms`（22 文件）/`pnpm test:flows`（20 文件）未整目录全跑而按受影响文件覆盖，`test:recycle` 未单独跑（`data-permission-enforcement` 已含回收站边界用例）；实现侧已知取舍见 README「v8 数据权限已知取舍与边界」（仅 `created_by` 口径、不做归属转移与历史迁移、组合视图仅主表过滤、看板全局统计、自定义 API 视图透传、业务应用无提示、无审计日志/批量配置）。
- **v8 两轴 code-review（基线 `2f24e7f`）与修复**：Standards 轴无阻断问题；Spec 轴无阻断问题。已修复的评审发现：修复 `FlowEngineService.submitFlow` 对受限用户提交非本人记录未校验的越权缺口（现按 404「记录不存在」拒绝，`158fcbf`）；`RoleTable` 数据权限列仅在角色管理列表显示、选角色弹窗不显示（`f9ef69d`）；`FormRecordService.updateRecord` 先完成受限非本人 404 判定再解析 payload（`42b4380`）；补充回收站恢复保留 `dataPermission` 开关的 Seam A 用例（US11，`8579c35`）；移除未使用的 `DataPermissionService.isRestrictedById`（`c50cd5e`）。修复分支 `review/v8-fixes` 合并回集成分支（合并提交 `d57d750`）。已知取舍（低风险不强行重构）：用户/角色/组织三处数据权限卡片样式各自维护（`.dp-*` 重复）；新增 E2E 局部 helper 与既有 `e2e/helpers.ts` 局部重复；`parseBooleanFlag` 与 `DATA_PERMISSION_TYPE_ERROR` 存在镜像；`FormOptionService.viewer?` 为可选参数；用户列表对 admin 额外展示来源小字「超管豁免」；列表数据权限列不做服务端排序；视图设计器无独立数据预览入口、看板 E2E 仅断言指标卡（自定义图表由 Seam A 覆盖），自定义按钮脚本与待办浮窗为构造性复用覆盖。
- **v8 最终验证（集成分支 tip `d57d750`，含 `review/v8-fixes` 合并；随本回填提交）**：`pnpm typecheck`、`pnpm lint`、`pnpm format:check`、`pnpm build` 全绿；review 修复后 Seam A `data-permission-config` 15、`data-permission-enforcement` 8、`data-permission-view` 7、`flow-submit` 8、`form-records` 9 全通过；Seam B `pnpm test:e2e data-permission` 4 文件 9 例全通过（2.7 分钟）、`user-role-picker` 2 例通过；根 `package.json` version `0.3.0`。Spec #130 与子票 #131–#137 全部合并关闭；集成分支 `feat/lingcraft-oa-v8` 已推送 origin。

## v7 实施（Spec #113：刷新当前标签、全列表列排序、表单组件与上传卡片、流程锚点/会签撤回/即时记录/报错通知、发布版本号与设置版本检查）

- 规格与决策：Spec #113，子票 #114–#128；`GLOSSARY.md`、ADR-0024 增补、ADR-0026、ADR-0027；基线提交 `1f28c0c`；已确认 UI 设计样稿 `docs/design/v7-version-ui/`（全 A）。
- 子票与合并记录（隔离 worktree 并行实施、串行合并到本地 `feat/lingcraft-oa-v1`，未 push / 未合 main）：

| 票 | 内容 | 状态 / 合并提交 |
|---|---|---|
| #114 | 窗口刷新：仅刷新当前激活标签，保留全部已打开标签 | 已合并 `3e4e3d5` |
- #114 窗口刷新仅刷新当前激活标签并保留全部标签 合并提交 `3e4e3d543389f0be62b20eb434b67bdf53f507fe`（typecheck/lint/format/build、desktop.spec 21/21）
| #115 | 表单设计器：补齐文字/展示值/链接/段落/中文大写金额组件图标 | 已合并 `c8a124c` |
- #115 表单设计器 5 个组件图标补齐 合并提交 `c8a124ce6b4cd15bfdde96c0efab36f191a7e420`（typecheck/lint/format/build、form-designer-component-icons + form-display-components E2E 通过）
| #116 | 上传字段：运行时改为 picture-card 卡片网格与文件类型图标 | 已合并 `b23e92c` |
- #116 上传字段 picture-card 卡片网格与文件类型图标 合并提交 `b23e92c4f587ccd49441561c341c7218a504c4d5`（typecheck/lint/format/build、form-upload-card + form-canvas-preview E2E 通过）
| #117 | 流程：开始节点四向锚点并允许入线（退回发起人） | 已合并 `703a7cf` |
- #117 流程：开始节点四向锚点并允许入线 合并提交 `703a7cfac30606b7c97571aa98d89c6ac558f52a`（typecheck/lint/format/build、flow-def 13 + flow-return 4、flow-edge-anchors + flow-canvas-interactions 10 例）
| #118 | 流程：会签进行中可撤回本人已同意的审批 | 已合并 `7ac3736` |
- #118 流程：会签进行中可撤回本人已同意的审批 合并提交 `7ac3736ccebb0a227415e16ebf7be5f279241040`（typecheck/lint/format/build、flow-withdraw-approve 14 + flow-rounds 4 + flow-transfer-withdraw 8、flow-countersign-withdraw + flow-approval-record 5 例）
| #119 | 审批记录：当前节点卡即时显示审批备注与转交信息 | 已合并 `4728b49` |
- #119 审批记录当前节点卡即时显示审批备注与转交信息 合并提交 `4728b49c2011fc45e59a7d8653da893b9350a586`（typecheck/lint/format/build、flow-approval-record + flow-transfer-undo + flow-runtime-entry 14 例）
| #120 | 表单运行时：顶部报错统一改为 Notification | 已合并 `877f2f7` |
- #120 表单运行时顶部报错统一改为 Notification 合并提交 `877f2f74a10ff0557bcd69a4e8b8eb941793d167`（typecheck/lint/format/build、flow-transfer-undo + form 等 32 例 E2E 通过）
| #121 | 列排序底座与视图运行时（含 API 自定义数据源透传） | 已合并 `d195028` |
- #121 列排序底座与视图运行时（含 API 自定义数据源透传） 合并提交 `d19502816f3fe2da7d65e904062510b90fa1a5c0`（共享 table_sort + useColumnSort；view-sort 5 + view-api-data 6、view-sort/view/view-sources E2E 8 例；typecheck/lint/format/build）
| #122 | 列排序：用户、角色、组织成员与弹窗选择器表格 | 已合并 `e3b40dc` |
- #122 列排序：用户、角色、组织成员与弹窗选择器表格 合并提交 `e3b40dce75bdd64d41e4f03bbb3203ea4156a400`（用户/角色接口白名单排序、UserTable/RoleTable/UserPickerDialog/RoleTable 选择器列排序；Seam A 50 例、user-role-sort 3 + 既有 11 例、typecheck/lint/format/build）
| #123 | 列排序：菜单、表单、视图、流程、看板管理列表 | 已合并 `24d5ff1` |
- #123 列排序：菜单、表单、视图、流程、看板管理列表 合并提交 `24d5ff1558de7b2f81c747c94407fc497acbca76`（五列表后端白名单排序 + 前端 useColumnSort 接入；Seam A 10 文件 79 例、list-sort/menu-button/list-enhancements 7 例、typecheck/lint/format/build）
| #124 | 列排序：工作台五页签列表 | 已合并 `ebae035` |
- #124 列排序：工作台五页签列表 合并提交 `ebae0359706f1170e43816037f2c6dbc95b1523c`（/api/flow-center 五接口白名单排序 + FlowCenterView 接入 useColumnSort；flow-center-sort 4 + flow-drafts 7、workbench-sort + workbench 9 例、typecheck/lint/format/build）
| #125 | 列排序：文件管理与回收站列表 | 已合并 `2f13bee` |
- #125 列排序：文件管理与回收站列表 合并提交 `2f13beeb904f96105a07a9d1b5e94445b9ce9a47`（文件/搜索与回收站三列表白名单排序 + 表格接入 useColumnSort；file-manage 14 + recycle-bin 13 + builtin-recycle 7、list-sort-files-recycle 2 + file/recycle-bin 19 例、typecheck/lint/format/build）
| #126 | 发布版本号：默认版本、发布链路与发布弹窗版本号 | 已合并 `9816b91` |
- #126 发布版本号：默认版本、发布链路与发布弹窗版本号 合并提交 `9816b9146ece3565b6a2e66e6ab9ec0ae5fd9b45`（defaultVersion、publish version 校验/回退/任务传打包器、元数据写入、发布弹窗版本号输入、根版本升 0.2.0；release-actions/base/version-info 25 + release-scripts 16 + release-manage 9、typecheck/lint/format/build）
| #127 | 发布版本号：发布管理顶部当前版本与版本列表版本号列 | 已合并 `750e737` |
- #127 发布版本号：发布管理顶部当前版本与版本列表版本号列 合并提交 `750e737642745fa0c164966dcf87a0d687e4ab19`（A 方案：标题当前版本胶囊、当前版本卡版本号+releaseId、独立版本号列/当前标/搜索、窄窗不溢出；release-manage 12 例、typecheck/lint/format/build）
| #128 | 设置：版本与更新卡片及检查最新版本 | 已合并 `ca89549` |
- #128 设置页「版本与更新」卡片与检查最新版本 合并提交 `ca8954954bb1217083a1533e58661a672cb021a8`（release-version-info 7/7 + settings/version-update/settings-version 10/10、typecheck/lint/format/build）

- **v7 两轴 code-review 修复与已知取舍**：修复工作台排序白名单原型链绕过（`parseTableSortFields`/`sortTableItems` 仅认自有键，补 `__proto__/constructor/toString/valueOf/hasOwnProperty` 五页签 400 用例）；统一 Role/Recycle/Flow 三处内存排序复用 `server/app/lib/table_sort.ts`（`parseTableSortFields`/`sortTableItems`/`compareTableSortValues`，Role 复用 `paginate`，Recycle 不再以逻辑字段名占位 SQL 列表达式）；开发环境 `version-info` 的 `version` 改为仅以根 `package.json` 为准（`web/dist/version.json` 仅补 `releaseId`/`buildTime`）；打包器版本号去掉 `server/package.json` 与 `'0.1.0'` 回退，根 `package.json` 缺失/空 `version` 与 `release_version.ts` 同口径明确拒绝；README 同步 v7 用户可见行为与接口（开始节点四向锚点、窗口刷新、表单 5 图标与上传卡片、`ElNotification`、会签撤回同意、审批记录当前节点卡、统一列排序、发布版本号与版本检查）；ADR-0026 明确发布管理版本台账不新增列头排序、保持「当前版本优先、同组按 releaseId 倒序」。已知取舍/技术债（低风险不强行重构）：前端 5 个面板重复 sort change 包装与 `usePagedList` 未用排序对象分支；设置页版本检查/格式化/剪贴板与既有组件小重复；版本号正则与前后端可排字段类型黑名单镜像；E2E 新 spec 局部开窗 helper 未收口；`ReleaseRegistryService.getContext` 可选 `packageRoot` 默认空串；发布台账物理删除后行版本号显示 `—`（元数据随包删除；转推/切换保留原包版本号口径）。测试覆盖已知低风险项：发布 `version` 经任务链到打包器的真实子进程传递由打包器/脚本测试覆盖，未做 HTTP 端到端真实构建断言。
- **v7 收尾验证（集成分支 tip `6393be5`，含 `review/v7-fixes` 合并）**：`pnpm typecheck`、`pnpm lint`、`pnpm format:check`、`pnpm build` 全绿；`pnpm test:scripts` 8 文件 71 例全绿；评审修复后关键 Seam B 回归（workbench-sort、list-sort-files-recycle、release-manage、settings-version）19 例通过；各票合并时已分别复跑受影响 Seam A/B 与 release 脚本测试。根 `package.json` version `0.2.0`。Spec #113 与子票 #114–#128 全部合并关闭，未 push / 未合 main。

## v6 实施（Spec #102：表单/流程设计评审修复）

- 规格与决策：Spec #102，`GLOSSARY.md`（撤回/撤回审批/撤回转交/退回转交人/轮次）、ADR-0022～0025；基线提交 `0027d8a`；交互基准原型分支 `prototype/form-flow-design` → `docs/design/form-flow-prototype.html`。
- 子票与合并记录（隔离 worktree 并行实施、串行合并到本地 `feat/lingcraft-oa-v1`，未 push / 未合 main）：

| 票 | 内容 | 状态 / 合并提交 |
|---|---|---|
| #103 | 表单：隐藏配置入口收敛 | 已合并 |
- #103 隐藏配置入口收敛 合并提交 `b60be14fedf626fbf3be0c3799db5e5bf60f13d3`（移除原生属性顶部隐藏开关与字段演进隐藏/停用开关、仅留 LingCraft 扩展隐藏字段、改类型保留 lcHidden；Seam A form-evolution 10 + form-field-config 5 + form-hidden-carry 3、Seam B form-designer-cleanup 3 + form 4、静态四项全绿）
| #104 | 流程：出入线锚点持久化 | 已合并 |
- #104 出入线锚点持久化 合并提交 `4bd036c231f637ad0778f473e8f1bc02194b4972`（v3 边可选 sourceAnchor/targetAnchor 校验与保存回读、开始仅 right/结束仅 left、实例快照沿用、设计器锚点双向映射与旧定义回退；Seam A flow-def 13 + flow-submit 8 + flow-comment 6、Seam B flow-edge-anchors 2、静态四项全绿）
| #105 | 流程：发起人撤回截止条件 + 动作能力字段 | 已合并 |
- #105 发起人撤回截止条件 + 动作能力字段 合并提交 `fd7d2a8ff0d97dddb48325ad11c7b70c2ff7aaf8`（详情/我发起的返回 capabilities，撤回校验下一节点无人处理，前端两处入口按能力渲染；Seam A flows 75 例含新增 4、Seam B flow-runtime-entry 6、静态四项全绿）
| #106 | 流程：审批轮次模型与审批记录按轮次渲染 | 已合并 |
- #106 审批轮次模型与审批记录按轮次渲染 合并提交 `0ff4e84ebf4e4847d439c46cb96eff0deb82972a`（flow_task/flow_approval_record 增 round 启动幂等补列、详情带 round 与 rounds 聚合、旧实例推导；审批记录按轮次卡渲染与当前轮待审批人数；Seam A flow-rounds 3 + migration 1 + flows 回归、Seam B flow-approval-record 3 + flow-runtime-entry 6、静态四项全绿）
| #107 | 流程：审批人「撤回审批」 | 已合并 |
- #107 审批人「撤回审批」 合并提交 `608cf497cd8995ca565c4e1444908e0e39c5e49f`（POST /tasks/:id/withdraw-approve、capabilities.withdrawApproveTaskIds、withdraw_approve 历史归原节点原轮次、取消下一节点本轮待办、实例回原节点并按快照重建新一轮全员待办；Seam A flow-withdraw-approve 8 + flow-transfer-withdraw 7 + flow-rounds 3、Seam B flow-runtime-entry 7 + flow-approval-record 3、静态四项全绿）
| #108 | 流程：转交撤回 / 退回转交人 | 已合并 |
- #108 转交撤回 / 退回转交人 合并提交 `139f90a35b92263a3f6470d78b1120bb5027728c`（transfer-revoke/transfer-return 接口与 transferRevokeTaskIds/transferReturnTaskIds 能力字段、直接转交通道校验、审批备注可跳过、cancelled 记未处理并为转交人同节点同轮重建待办、历史动作文案；与 #107 冲突 11 文件已合并解冲突；Seam A 6 文件 32 例、Seam B flow-transfer-undo 2 + flow-runtime-entry 7 + flow-approval-record 3、静态四项全绿）
| #109 | 表单：组件联动统一执行器与动作语义 | 已合并 |
- #109 组件联动统一执行器与动作语义 合并提交 `172c338132d05b5accd63fb70f9a449d7c55ddb9`（动作归一 visible/hide/disable/enable 兼容旧值、服务端派生与运行时执行器统一、control 从渲染树剥离、无字段组件 400；Seam A form-field-config 6 + form-rule-contract 7 + form-rule-legacy 3 + form-records 9 + form-hidden-carry 3、Seam B form-linkage-executor 1 + form-v2 3 + form 4、静态四项全绿）
| #110 | 表单：组件联动「可视化 + JSON」配置编辑器 | 已合并 |
- #110 组件联动「可视化 + JSON」配置编辑器 合并提交 `e1aec453761f9e5724ee914cfc637389a1951ab7`（关闭原生联动编辑、LingCraft 扩展内可视化|JSON 双向编辑器、handle 脚本保留行、校验失败不回写、30 条/20 字段上限、运行时预览；含自定义浏览器 tab favicon（web/public/favicon.ico + index.html link）；Seam A form-field-config 6 + form-rule-contract 7、Seam B form-linkage-editor 4 + form-formula-dialog 2 + form-designer-cleanup 3 + form-linkage-executor 1 + form 4、静态四项全绿）
| #111 | 表单：计算公式校验底座与共享解析器 | 已合并 |
- #111 计算公式校验底座与共享解析器 合并提交 `e59f22a381492c4259801c9acfa9612934b551c9`（服务端公式引用校验/旧公式豁免 + 前端共享解析器与即时校验 + E2E；Seam A form-formula-validation 6 + 回归、Seam B form-formula-validation 2 + form 4、typecheck/lint/format/build 全绿）
| #112 | 表单：计算公式可视化弹窗 + IF 条件向导 | 已合并 |
- #112 计算公式可视化弹窗 + IF 条件向导 合并提交 `2620bc259307c9563d1fbd084f5392817d9217d9`（右栏公式摘要与配置按钮、弹窗字段/函数页签与运算符条、高亮与实时校验、试算区、IF 条件向导、旧公式原样保留；Seam A form-formula-validation 6、Seam B form-formula-dialog 2 + form-formula-validation 2 + form 4 + form-linkage-executor 1、静态四项全绿）
- **v6 两轴 code-review（固定点 `0027d8a`）与修复**：Standards/Spec 两轴审查完成，修复分支 `review/v6-fixes` 合并提交 `b1ad64288cdf062cf78671af2297ba27cafe70e9`（撤回截止条件按当前节点当前轮次判定并抽共享 helper、旧实例 NULL 轮次再入节点按推导 max+1 写新待办、新建/导入跳过联动隐藏字段时同步清 merged 入参、多转交任务逐任务渲染撤回转交/退回按钮、rejected 文案恢复「已驳回」、RoundStep 携带 isReturn、删死代码与重复 control 删除、E2E `createFlowCenterUser` 共用、README 补齐 #106/#110/#111/#112 契约、v6 状态表更新；复验 typecheck/lint/format/build 与 flow-transfer-withdraw 8 + flow-withdraw-approve 10 等受影响用例通过）。已知取舍：`FormDesigner.vue` 用第三方内部类 CSS 隐藏原生开关、`FlowEngineService.ts` 不整体拆分、favicon 为用户追加任务、E2E 拖拽 helper 历史重复。
- **v6 收尾 `/retro`（环境改进，不改产品代码）**：`orchestration-playbook.md` 补充 v6 并行实测/冲突热点/Node 22 PATH 前缀/gh 代理重试/清理脚本经验；`merge-ticket.mjs` 的 gh 评论与关票改为 3 次重试（奇数次默认代理、偶数次直连）且锚点行「待实施」自动置为「已合并 `<shortSha>`」；新增 `scripts/orchestrate/clean-worktrees.mjs` + `scripts/test/clean-worktrees.test.mjs`；E2E server 启动超时 120s→240s、Seam A `hookTimeout` 60s→120s、`flow-canvas-interactions` 保存竞态改为等待响应（6/6 通过）；README 补 Node PATH 隔离说明。已知环境问题：本机慢负载下 `test:scripts` 全量里 `release-scripts.test.mjs` 仍有 8 例超时失败（如 `--gen-manifest-only` 60s 超时，非本次改动引入），定向 orchestrator 脚本测试 10/10 通过。

## v5 实施（Spec #73：桌面持久化/图标、全局选择器、表单草稿与审批记录、流程组织化、文件/回收站、环境数据同步）

- 规格与决策：`GLOSSARY.md` 更新、`docs/adr/0018-environment-data-sync.md`、已确认 UI 样例 `docs/design/v5-samples/`（icons/approval-record/picker，基线提交 `a98b116`）。
- 子票与合并记录（串行 worktree 实施合并到本地 `feat/lingcraft-oa-v1`，未 push / 未合 main）：

| 票 | 内容 | 状态 / 合并提交 |
|---|---|---|
| #74 | 桌面窗口最小化状态持久化 | 已合并 `684ab29` |
- #74 桌面窗口最小化持久化 合并提交 `684ab290698161b3e03007f4d181f6857b2e7062`（desktop.spec 21 用例、typecheck/lint/format/build 通过；minimized 纳入 localStorage，刷新恢复最小化态）
| #75 | 表格列宽拖拽与分页 pageSize 本地化 | 已合并 `8e0226e` |
- #75 表格列宽拖拽与分页 pageSize 本地化 合并提交 `8e0226e9a674726800218f71b5f73295494e7035`（useTablePrefs + 视图运行时与十余内置列表接入；修正登出竞态与拖拽静默失效后 table-prefs.spec 连跑两轮 3/3 通过；typecheck/lint/format/build 通过）
| #76 | 扁平彩色图标体系（内置应用 + 文件类型） | 已合并 `d7323ec` |
- #76 扁平彩色图标体系 合并提交 `d7323ec4bc6cea7c0d8651f55d1c0f30a36a6390`（svg 注册表 + MenuIcon svg 类型 + 内置种子 svg 化与启动幂等迁移 + 菜单/分组图标选择器 + 文件彩色折角纸与双色文件夹；Seam A bootstrap 12 + menus 39、Seam B svg-icons/file 12 全过；附带对齐 Seam A 测试库守卫与两处测试口径到隔离库/svg 类型）
| #77 | 全局选择器统一升级（表格化弹窗 + 全入口替换） | 已合并 `8c5320f` |
- #77 全局选择器统一 合并提交 `8c5320ff01b2c8f55d25ef59b15f0e808a8d62e1`（两阶段：首任子代理额度耗尽截断 → WIP 检查点 0535374 → 续做完成；表格化 UserPickerDialog + Role/Dept 共用 960px PickerShell + 可配单/多选 + 流程设计器/提交自选/表单字段入口全部换为触发器→全局弹窗，RemoteUserSelect 退役且无引用残留；Seam A depts 20 + users 44、Seam B 27/27、typecheck/lint/format/build 全绿）
| #78 | 表单运行时重构（宽度自适应 + 入口语义 + 草稿矩阵） | 已拆分为 #87 / #88（伞票） |
| #79 | 审批备注开关 + 审批记录步骤条重设计 | 已拆分为 #89 / #90（伞票） |
| #80 | 表单设计器（暗色label + 画布真实渲染 + 按钮无icon + 废弃组件清理） | 已拆分为 #95 / #96（伞票；#95 依赖 #86） |
| #81 | 视图设计器（按钮无icon + 行双击进详情） | 已合并 `8bbcd1d` |
- #81 视图按钮无 icon + 行双击详情 合并提交 `8bbcd1ddf7950457046392f093995fce6033d8ae`（服务端 ViewService 视图侧空 icon 不再回退目录默认图标，表单侧留给 #78；数据行双击开只读详情并拦截勾选单元格二次勾选；Seam A views/buttons 69、Seam B 新 spec 2 + 既有 view 13、typecheck/lint/format/build 全绿）
| #82 | 流程设计器（单向箭头 + 组织抄送/审批 + 发起人自选字段绑定） | 已拆分为 #91 / #92（伞票） |
| #83 | 文件管理（双击直链新标签 + txt编码修复） | 已合并 `5d28759` |
- #83 文件双击直链 + txt 编码 合并提交 `5d28759809e51603c93dad8ebcffd816f7b6586e`（新增 server/app/lib/text_charset.ts：text/* 直链按文件头探测补 charset，UTF-8 BOM/合法→utf-8 否则 gbk，读取时探测故存量文件生效；文件管理表格行与资源管理器图标双击改 window.open 新标签开直链，右键预览保留、文件夹双击仍进入；Seam A files 20/20、Seam B file 10/10、静态四项全绿。已知限制：UTF-16 BOM 文本仍回退 gbk、仅探测前 64KB、未做 GBK 可解码性校验）
| #84 | 回收站（应用名列 + 查看已删记录详情） | 已合并 `5851774` |
- #84 回收站应用名列 + 查看已删记录 合并提交 `58517746f85b3e328be19da32abf222650ecb03b`（数据页签新增应用名列：contentType=form + target=formId 的菜单名，多菜单逗号分隔、无菜单显示 —；新增 GET /api/recycle/records/:formId/:recordId 只读读取已删记录，SQL 层 is_deleted=1 AND deleted_by=当前用户 隔离、admin 不豁免、未删/他人/不存在一律 404；回收站窗口内开表单只读子标签，无流程按钮不可编辑；Seam A recycle 15/15、Seam B recycle-bin 7/7、静态四项全绿。待确认：应用名是否需扩展计入引用该表单的视图菜单）
| #85 | 发布管理：环境数据同步 | 已拆分为 #93 / #94（伞票） |
| #86 | 开发环境存量数据清理 | 已合并 `f08d0a0` |
- #86 开发环境存量清理 合并提交 `f08d0a0298c6ec314f3f1ac1656e77c6d3ae4751`（受控幂等脚本 server/scripts/clean-dev-legacy.mjs + runner，入口 pnpm --filter @lingcraft/server run db:clean:dev；守卫：LC_RUNTIME_ENV=development、test 库名默认拒绝、必须 --apply、执行前 mysqldump 快照失败即中止零改动；清理表单业务表行 + 视图/表单/流程按钮 icon 置空 + 表单定义移除 lcUserSelect/lcDeptSelect（不 DROP 物理列）+ 流程运行数据五表子先父后清空（flow_approval_record/cc_record/route/task/instance），flow_def 定义与 serial_counter 保留；脚本测试 7/7、typecheck/lint/build 全绿。**已对开发库 LingCraft-OA 执行（2026-12-26，用户确认）**：业务行删除 2、废弃字段移除 1、流程运行数据 0、icon 置空 0，剩余待清理全 0；保留表单定义 3 / 视图定义 2 / sys_file 4 / sys_button 32；快照 `schema-harden-LingCraft-OA-20261226102920-23200-60645.sql`（3.7MB，脚本默认写临时目录，已复制到 `D:/workbench/backups/lingcraft/`））
| #87 | E1 表单运行时：宽度自适应 + 入口语义 | 已合并 `d840712` |
- #87 表单运行时入口语义 合并提交 `d8407122c6f42ff313d8194f8d93a4e476671b0a`（去掉 .runtime-form max-width:760px 随内容区自适应；编辑入口纯保存无流程按钮，服务端移除审批中更新限制（审批中可编辑靠按钮权限）；查看/双击只读详情按身份显示：待办审批人→节点出线审批按钮（开启备注先弹共用 ApprovalCommentDialog）、发起人审批中→撤回、已驳回/已撤回→重新提交、其他人只读；e2e flow-runtime-entry 4 + view 3、test:flows 58、静态四项全绿。已知：非视图的表单菜单根入口保持原提交审批与审批中只读（草稿矩阵见 #88）；发起人自选重新提交 UI 未 e2e；README 与 #91 段落冲突已合并两侧语义）
| #88 | E2 表单运行时：草稿矩阵重构 | 已合并 `bfdb5e5` |
- #88 草稿矩阵重构 合并提交 `bfdb5e52a705cf39cd6882840379871541cf9a7c`（删除 mergeSaveSubmit（前后端+配置面板+测试）；draftEnabled 新建默认 true，存量 mergeSaveSubmit=true 幂等迁移为 draftEnabled=true（bootstrap）；按钮矩阵：开启草稿新建仅保存、保存后当前标签原地转详情、草稿详情=保存+提交；关闭草稿新建仅提交；无流程仅保存；表单菜单根入口一并纳入；e2e form-draft-matrix + form + user-picker-remote + workbench/enhancements 定向、test:forms 113、静态四项全绿；顺带修 #95 遗留 form.spec 调色板与 user-picker-remote userSelect 断言）
| #89 | F1 审批备注：节点开关 + 弹窗输入 | 已合并 `63acf2b` |
- #89 审批备注 合并提交 `63acf2ba3416f44a5f35a050d591cd148bf49c1d`（FlowNode 新增 commentEnabled：缺省关/旧定义与在途快照兼容/非法值 400；设计器节点面板开关；审批/退回/转交在开关开启时先弹「填写审批备注」0/500 可跳过、关闭时直接执行；术语统一「审批备注」；Seam A flows 55 用例含新 flow-comment 5 例、Seam B 新 spec 3 + flow/flow-buttons/todo-widget/workbench 全绿、静态四项全绿。已知：审批按钮组仅在 FlowDetailDrawer（工作台+待办浮窗）渲染，FormRuntimeView 只有提交审批；服务端不拦截「开关关闭却带 comment」的请求（开关只控 UI 弹窗））
| #90 | F2 审批记录步骤条重设计 | 已合并 `ce51422` |
- #90 审批记录步骤条重设计 合并提交 `ce51422162f034e4062c3fd92cd6272d42af034c`（流程详情追加只读 nodePreviews：未来节点审批人预解析 + 出线分支数；ApprovalRecordPanel 改纵向步骤条四态（已完成/当前待审批+或签会签/未来主路径预览/空态）+ 多分支标注；设计器仅改 lcApprovalRecord 占位为 miniature 步骤条；Seam A flows 58 用例（新 3）、Seam B 新 spec 2 + form-enhancements 8、静态四项全绿。已知：完成/退回圆点用语义 soft 底+描边以守对比度契约；未来预解析优先当前定义、缺失回退实例快照（发起后改流程预览可能与快照不一致）；旧在途实例无预览显示「审批人待流转时确定」；Seam B 未覆盖发起人自选「提交时指定」UI 与转交目标行）
| #91 | I1 流程：单向箭头 + 组织抄送/审批 | 已合并 `36da0ab` |
- #91 流程单向箭头 + 组织抄送/审批 合并提交 `36da0ab18bdb70232157683270c3e0d0436b4c9e`（连线改单向箭头（去 LogicFlow 起点 marker）；抄送/审批新增「指定组织」：全局 DeptPickerTrigger 可多选部门，取所选部门直属启用成员，抄送与角色展开口径一致在提交/流转瞬间快照，不含子部门；审批指定组织走或签/会签，空部门提交时阻断；新增 flow-org.test.ts 6 + e2e flow-org.spec.ts、Seam A flows 64、Seam B flow 相关 6 spec 17 例、静态四项全绿。已知：空部门仅提交时阻断（保存仅校验部门存在）；未含发起人自选字段绑定（#92））
| #92 | I2 流程：发起人自选绑定表单字段 | 已合并 `ee87d49` |
- #92 发起人自选绑定表单字段 合并提交 `ee87d49ee70b1e1c7cd55f831fbfdd5ef9582634`（v3 DSL initiatorSelect 新增可选 initiatorField（缺省=未绑定兼容旧定义）；保存校验字段存在且类型 userPicker（非法 400）；提交时绑定字段取提交瞬间字段值（多选展全部 ID 去重）作审批人快照、空值 400 阻断；未绑定保留 approverSelections 手动选人；设计器字段下拉 + 运行时绑定节点不渲染手动选人；新增 flow-initiator-field.test.ts 5 + e2e flow-initiator-field.spec.ts、Seam A flows 69 例、静态四项全绿（首轮 test:flows 偶发失败，重跑 15 文件 69 例全绿）、静态四项全绿。已知：保存不校验字段隐藏状态；重新提交绑定路径与编辑已有绑定流程未专门 e2e）
- #92 发起人自选绑定表单字段 提交 `c824f61` / `cbb8f72` / `beb04fd` / `7035665`（v3 DSL `initiatorSelect` 新增可选 `initiatorField`，缺省/空白=未绑定兼容旧定义；保存校验绑定字段存在且类型为 `userPicker`（非法 400），`/api/flows/bound` 返回 `initiatorSelectNodes[].initiatorField`；提交时绑定字段取提交瞬间字段值（多选展开全部所选 ID 去重）作为审批人写入实例快照，空值 400 阻断并提示，未绑定保持 `approverSelections` 手动选择；设计器审批人类型「发起人自选」显示绑定表单 userPicker 字段下拉并序列化/本地校验；运行时绑定节点不渲染手动选人、提交前校验字段非空，重新提交同口径；新增 flow-initiator-field.test.ts 5 + e2e flow-initiator-field.spec.ts、Seam A flows 15 文件 69 例、既有 #77 手动发起人自选 e2e 回归、静态四项全绿。已知：保存校验仅要求字段存在且类型为 userPicker（不校验字段隐藏状态）；重新提交绑定字段路径未新增 e2e；设计器编辑已有绑定流程未新增 e2e）
- 流程设计器连线配色 / 滚轮缩放 / 审批备注迁移至审批出线（2026-12-27，未关单）：全部连线可配置画布颜色（`#RRGGBB` 经主题令牌色板/自定义/恢复默认，存 `edge.color`，仅设计器画布与箭头生效）；画布滚轮缩放 0.5–2.0；审批备注由节点 `commentEnabled` 迁至审批出线 `button.commentEnabled`，保存/提交时旧节点开关自动下发到该节点全部审批出线并移除节点旧字段、在途实例快照缺按钮级字段时回退节点级字段，详情 `actionButtons[].commentEnabled` 逐按钮控制弹窗（转交等非出线动作沿用详情聚合开关）；表单 `lcApprovalRecord` 设 100% 宽修复 form-create `.fc-form-row` flex 子项收缩。README、GLOSSARY、ADR-0013 实施备注同步；Seam A `test:flows` 15 文件 71 例、相关 Seam B 4 spec 13 例、format/lint/typecheck 全绿。已知：服务端仍不拒绝「开关关闭却带 comment」的请求（同 #89 遗留口径）。
- 工作台/待办浮窗流程详情入口统一为记录只读详情页（2026-12-27，未开票）：工作台待办「处理」、已办/我发起的/抄送我的「查看详情」与桌面待办浮窗点击条目统一打开与视图「查看」一致的记录只读详情（工作台窗口内「查看：表单名」子标签；浮窗有该表单菜单权限则打开表单菜单窗口根标签只读详情，否则打开工作台窗口再开子标签）；转交并入只读详情操作区（选接收人，出线/详情聚合开启审批备注时先弹共用审批备注弹窗，未选人提示错误）；处理成功不关闭子标签、原地刷新并经标签上下文通知同窗口父列表刷新，待办浮窗启用时立即刷新；`FlowDetailDrawer.vue` 及其样式与专用 e2e 选择器删除；`PermissionService.assertCanViewForm` 允许仅有工作台（`flow-center`）菜单权限的用户读取表单定义（工作台/浮窗只读详情按表单定义渲染），form-approval-record 测试补 200/403 断言；改写 flow / flow-buttons / flow-approval-comment / workbench / todo-widget / form-flow-button-no-icon e2e 为只读详情页断言并新增浮窗「有表单菜单权限」分支用例。决策与取舍见 ADR-0020，README（桌面/流程/表单定义/工作台/流程按钮条目）与 GLOSSARY 同步，GLOSSARY 更新「待办浮窗」并新增「记录只读详情页」。验证：typecheck / lint / prettier / build 通过；Seam A `form-approval-record` 3 例、Seam B `flow.spec` 只读详情定向用例通过（含审批记录原地刷新断言）。已知：审批进度/任务/历史仅在表单配置了审批记录组件时展示；仅具工作台权限且无提交按钮权限的发起人无法在详情页重新提交（与既有重新提交权限口径一致）。评审遗留收敛：审批记录组件随同意/转交/撤回经运行时 `flowDetailRefreshSeq`（`ApprovalRecordPanel` `refreshSeq`）原地重载、`e2e/flow.spec.ts` 补审批记录原地刷新断言并同步出线 `commentEnabled` 断言、`openTodoDetail` 抽至 `e2e/helpers.ts` 供 4 个 spec 复用、`desktop.openRecordDetail`（目标对象化 + `formMenusFor` 共享表单菜单查找，浮窗同参数重开时经 `activateTab` 切回根标签）统一只读详情打开入口、`todoWidget.refreshIfActive()` 供详情页刷新、详情动作成功后的父列表/浮窗通知前移到重新拉取之前（重新拉取失败不影响通知）、清理抽屉遗留死代码（`flow-format.ts` 的 `formatFlowFieldValue`/`flowHistoryActionText`/`flowNodeTypeLabel`/`flowProgressStatusLabel` 与 `api/flows.ts` 的 `fetchFlowDetail`/`rejectTask`）、同步审批备注归属与弹窗头注释、补「开关关闭直接转交不弹窗」e2e。已知（旧版兼容）：旧版（非 v3）在途实例的 `rejectButtons` 退回按钮组不再由详情页渲染（只读详情页仅按 `actionButtons` 渲染）。
| #93 | L1 数据同步：后端任务与运维脚本 | 已拆分为 #99 / #100 / #101（伞票；预研结论见 #93 评论） |
| #94 | L2 数据同步：前端按钮/权限/强确认 | 已合并 `199177d` |
- #94 数据同步前端 合并提交 `199177d5032392f07e731805ee26db9887f5841c`（发布管理按环境角色显示同步按钮（开发：同步测试/生产环境数据；测试：同步生产环境数据；生产隐藏）+ menu:<menuId>:syncData 权限 + 强确认弹窗（输入源环境名）；同步中维护遮罩 + 停止任务轮询 + 轮询 /api/health 恢复后强制重新登录（登录页提示用源环境账号重登）；新增 health api、syncPending、ReleaseSyncDialog/ReleaseMaintenanceOverlay；后端补齐 GET /tasks/:taskId 的 dev 命名空间；新增 test:e2e:prod-role 脚本；test/release 60 例、release-manage 9 + test-role 3 + prod-role 1 通过、静态四项全绿）
| #95 | G1 表单设计器：暗色label + 按钮无icon + 废弃组件 | 已合并 `52ccf20` |
- #95 表单设计器清理 合并提交 `52ccf207e1c7dc911423901bb5daecb0667187bf`（F1 样式区 label 写死色收口 `--lc-text-2`；F7 表单按钮/布局节点/旧目录转内联/审批连线按钮去图标回退（视图侧与内置固定按钮未动）；F8 web 侧彻底移除 lcUserSelect/lcDeptSelect（服务端保留历史类型容忍以兼容 #86 脚本与旧数据），角色选择器默认多选可配单选；Seam A forms 113/buttons 7/flows 55/views 62、Seam B theme-contrast+form-flow-button-no-icon+form-designer-cleanup+form-pickers、静态四项全绿。已知：视图/看板搜索控件 rolePicker→multiSelect 未按 multiple 调整（单选角色字段筛选仍多选）；FlowDetailDrawer 兜底按钮真实后端不可触发未 e2e）
| #96 | G2 表单设计器：画布真实渲染 + 样例数据 | 已合并 `798796c` |
- #96 表单设计器画布真实渲染 + 样例数据 合并提交 `798796c8f2eb5c587e2abc9a6f0e0601d8dbcf08`（新增 designer-preview.ts/.css：业务组件在画布按真实效果渲染 + 样例数据（子表单/表格表单样例行、选择器样例选中项、图表/展示类/布局容器真实渲染），画布仍只可选中配置不可编辑；审批记录保持 #90 miniature 步骤条；敏感/不可预览类型（音视频、无地址 iframe）用禁用外壳/空白占位，非法配置显示错误回退；新 e2e form-canvas-preview 4 例 + form/form-designer-cleanup/form-enhancements/form-charts/form-display/pro/flow-approval-record/theme-contrast 回归 29 例、静态四项全绿。已知：重开已保存弹窗时右侧标题不回填旧值（既有 rule.title 归一化行为））
| #97 | K2 回收站应用名扩展计入视图菜单 | 已合并 `76ba6b0` |
| #98 | R1 评审修复：软删表单定义记录可查看 + 工作台表格本地化 + txt 编码可解码校验 | 已合并 `cbe6d63` |
- #98 评审修复 合并提交 `cbe6d6322372be9a039d32920d0a98ae1b31fc16`（P1：新增 GET /api/recycle/forms/:formId 含软删定义读取接口，仅当该表单下有本人已删记录才返回否则 404，deleted_by 隔离未放宽，deleted 模式改走该接口；P2：text_charset 补 charset 前做 GBK 可解码校验，判不出不补；P2：工作台五页签接 useTablePrefs('builtin:flow-center:<tab>') 并列宽/pageSize 记忆，persist 改为读回最新快照再合并；Seam A recycle 18 + files 21 + forms 113、Seam B 新增 2 用例、静态四项全绿。已知限制：ViewService 菜单侧 v1 遗留配置行空 icon 仍回退目录图标（按「仅改视图侧」界定））
| #99 | L1-A 数据同步：权限与只读骨架 | 已合并 `2cd9280` |
- #99 数据同步权限与只读骨架 合并提交 `2cd928044c0ff2be9a06063e3d3c614854720240`（`syncData` 固定按钮 + assertReleaseButtonPermission 联合类型；`POST /api/release/sync`：菜单权限→syncData 按钮权限→环境角色 [development, test]（admin 不豁免）→方向矩阵（dev←test|prod、test←prod、prod 403）→创建 pending 任务返回 taskId（无执行器）；新增开发环境任务命名空间与心跳；release-sync.test.ts 6 例 + test/release 27 + roles + buttons 全绿；顺带修 #76 遗留 release-base 内置菜单图标断言。已知：反向仅能由源环境表达；骨架无执行器任务停留 pending；GET /tasks/:taskId 未覆盖 dev 命名空间；心跳未 Seam A 覆盖；仓库无 test:release 脚本）
| #100 | L1-B 数据同步：源端只读拉取 | 已合并 `ab49efd` |
- #100 数据同步源端只读拉取 合并提交 `ab49efd5c24f88c90f8ba1ec86d54701f15a2374`（sync_pull.ts：远端只读脚本经 stdin/runSshNode 读 /etc/lingcraft/<env>.env → mysqldump --ignore-table 排除 sys_deploy_server/env/job → gzip 流式回传；uploads tar-over-SSH + stdoutFile；落本地临时区 + 大小/SHA-256 校验；密码只走子进程 MYSQL_PWD 不落日志；ReleaseActionService 接线；新增 release-sync-pull 两测试 9 例、release 42 例全绿、静态四项全绿。**测试环境真机只读验证成立**：lingcraft-deploy 免 sudo 读 test.env + mysqldump + uploads tar 均成功，未触碰生产 → 无需 93-D root wrapper；源库对象探测结果见票。未覆盖：仅拉取未导入（#101）；GET /tasks/:taskId 未覆盖 dev（#99 遗留））
| #101 | L1-C 数据同步：本机覆盖导入 + 维护态 | 已合并 `c2026cc` |
- #101 数据同步本机覆盖导入+维护态 合并提交 `c2026cc243b5cdacab812bcdeb2911f8c0dbb856`（进程内维护闸门中间件（/api/* 503，/api/health 放行）；sync_import 核心（守卫 fail-closed、导入前 backupDatabaseWithMysqldump 失败零改动、SET FOREIGN_KEY_CHECKS=0 下 DROP 非排除表（保留 sys_deploy_server/env/job 三表）、导入、uploads 先清空再解包）；sync-import CLI + db:align 对齐 CLI + 启动引导抽取；ReleaseActionService 串起 #99 骨架/#100 拉取/本票导入；test/release 12 文件 57 例、静态四项全绿。已知：Linux systemd 停→快照→导入→启→health 的 root wrapper/sudoers 编排未实现（现走进程内维护态 + 对齐 + 提示重启确认 health，与 ADR-0018 实施口径中「不碰生产 sudoers」一致）；前端遮罩/强登在 #94）
- #101 数据同步本机覆盖导入+维护态：`server/app/module/release/lib/sync_import.ts` 核心（产物 gzip/tar 路径校验 → mysqldump 快照失败零改动 → uploads 先清空再解包 → DROP 非排除表/视图 → 导入 → 三表行数复核）、CLI `scripts/sync-import-runner.ts`/`sync-import.mjs` + `db:sync:import`、独立对齐 CLI `db:align`（`align-schema-runner.ts`，复用 `app/lib/app_bootstrap.ts` 的 AppBootstrap，`refreshModelSchema` 清 Leoric 同步缓存）、进程内维护闸门 `app/lib/maintenance_state.ts` + `middleware/maintenance.ts`（仅 `/api/health` 放行，其余 `/api/*` 503 + Retry-After）、`ReleaseActionService.runSyncBackground` 串起 #100 拉取 → 维护态 → 覆盖导入 → 进程内 schema 对齐 → 解除维护态与 `syncResult` 完成提示；新增 `release-maintenance-gate`/`sync-import-cli`/`align-schema-cli`/`release-sync-pull-flow` 测试（隔离库）。**已知未覆盖**：Linux 测试机 systemd stop → 快照 → 导入 → start → `/api/health` 的 root wrapper/sudoers 编排未在本票实现（发布包不含 scripts；本票按 ADR-0018 在进程内维护态完成导入与 schema 对齐，测试环境提示重启测试服务并确认 `/api/health`），待后续运维票/确认；前端遮罩与强制重登在 #94；`GET /tasks/:taskId` 尚未覆盖 `dev` 命名空间。
- #97 回收站应用名计入视图菜单 合并提交 `76ba6b060e2c6a3ba2e28c50c7a552a57d8dd4d8`（RecycleService.loadAppNamesByFormId 合并表单菜单与 contentType=view 且数据源包含该表单的视图菜单：single 主表单、join 主表单+显式 joins、api 不计入；软删视图与损坏 joins 排除；按菜单 id 升序逗号分隔、无菜单显示 —；#84 固定的仅表单菜单用例已改写，Seam A recycle 17、Seam B recycle-bin 7、静态四项全绿。已知：按视图声明数据源计入，未复核被关联表单是否已软删（可能多计）；看板菜单未计入）

- **v5 两轴评审（代码审查员）已出结论**：P0 清理脚本环境守卫 fail-open 已修（`a9aff04`：必须显式 `LC_RUNTIME_ENV=development`、`MYSQL_HOST` 仅本机否则需 `--allow-remote`，脚本测试 9/9）；P1 回收站「查看」对已软删表单定义的记录失效 + P2 txt 编码可解码校验、工作台页签表格本地化 → 跟进票 #98；已知限制：菜单侧 v1 遗留配置行空 icon 仍回退目录图标（按「仅改视图侧」界定）。已核实无问题：动态 SQL 全参数化、`deleted_by` 隔离与权限无绕过、`window.open` 带 `noopener,noreferrer`、表偏好键含 userId、Seam A/B 无内部接口 mock、新增令牌深浅两套齐全、RemoteUserSelect 无残留引用。

## v5 进行中交接（账号切换快照 2026-12-26）

- 集成分支 `feat/lingcraft-oa-v1`，v5 基线 `a98b116`。已合并并关票：#74/#75/#76/#77/#81/#83/#84/#86/#88/#89/#90/#91/#92/#94/#95/#96/#97/#98/#99/#100/#101（各票合并提交与注记见上表及行下注记），v5 Spec #73 全部 31 张子票收官。
- 两轴评审（代码审查员）已出结论：P0 清理脚本守卫 fail-open 已修（`a9aff04`，脚本测试 9/9）；P1/P2 已由 #98 合并关票；`ViewService` 菜单侧 v1 遗留配置行空 icon 回退记为已知限制。
- 数据同步：#93 预研结论见 #93 评论；4 个实施决策已写入 ADR-0018 实施口径；拆为 #99 / #100 / #101，三者均已合并；#94 前端已解锁。
- 开发库 `LingCraft-OA` 存量清理已执行（2026-12-26，用户确认）：业务行删除 2、废弃字段移除 1；快照 `schema-harden-LingCraft-OA-20261226102920-23200-60645.sql` 已复制到 `D:/workbench/backups/lingcraft/`。

- **v5 回归验证（测试工程师，验证时 tip a103c6c）**：Seam A 401/402、目标 18 个 Seam B spec 91 例全过、全量 Seam B 174/177、`test:scripts` 36/36。2 个确定性失败为 #76 遗留测试适配（settings 桌面分组图标类型用例、menu-button 编辑内置菜单图标），已修并验证（settings 13/13、menu-button 3/3）；另 2 个桌面排序用例仅全量串行时出现、单独重跑不复现（抖动/偏好残留，待后续排查）。

### 收尾状态（2026-12-26 全部收官）

v5 全部子票已合并关票（含 #96，GitHub 已关闭）；无正在运行的会话、无未合并分支改动；工作树目录 `D:/workbench/OA/LingCraft-OA-wt/` 可清理。
- **最终全量回归与修复（提交 `c910045`）**：无产品缺陷；测试侧 5 类失败已修——固定按钮计数 41→42（#99 syncData）、默认 playwright 配置 `testIgnore` 角色专用 spec、`resetTestDatabase` 一并 DROP VIEW（防 mysqldump 1356 残留）、`sync-import-cli` 夹具自建 `sys_user`/`sys_deploy_*` 表、`form-business` 迁移到全局弹窗选择器、`workbench` #98 用例改为基线相对断言。复验：bootstrap 13、release 60、form-business+workbench 全绿；全量 Seam A 已提交后复跑。

### 待派队列

已清空（v5 全部子票已合并关票）。可选后续见「接手要点」最后一条。

### 接手要点（踩过的坑）

- 合并收尾用 `node scripts/orchestrate/merge-ticket.mjs`；`--check` 在 Windows 经 cmd 执行，**不能带 POSIX 环境变量前缀**（需 bash 另跑，或写成 `set VAR=..&& cmd`），否则误判失败。
- 连续创建会话时**每批最多 2 个并逐个确认 running**；同一时刻发起 5 个会在启动瞬间全部失败。
- 每个在跑票的测试必须带自己的隔离 env；禁止 `pnpm dev`（kill-dev-ports 会误杀其它票）。
- 待用户确认的小口径：#89 中「关闭审批备注时服务端是否拒绝带 comment 的请求」（现状：只控 UI、服务端放行）。

## v4 实施（Spec #67：主题/性能/流程画布/发布管理与阿里云上线）

- 规格与决策：`docs/specs/v4/`（00–05）、ADR-0014/0015/0016、修订 ADR-0006 派生色折叠口径、高保真原型与截图 `docs/design/v4-release-manage/`（基线提交 `76ef559`）。
- 子票与合并记录（串行 worktree 实施合并到本地 `feat/lingcraft-oa-v1`，未 push / 未合 main）：

| 票 | 内容 | 状态 / 合并提交 |
|---|---|---|
| #68 | 主题令牌阶梯与对比度护栏、FormCreate 暗色 label/事件弹窗/powered-by、角色权限 label/树、视图操作列自适应、资源管理器默认 50 与图片缩略图/预览、桌面手动拖拽排序 | 已合并 `75f0a9c`（合并后 typecheck/lint/format/build、Seam A settings 13 + bootstrap 10、Seam B 27 项通过） |
| #69 | 核心表结构治理、组织用户性能、部门成员模型与全局用户选择组件 | 已合并 `fefdad6`（分支树全量验证：typecheck/lint/format/build、Seam A 314 项与 depts/users/bootstrap/auth 等、Seam B 15 spec/52 唯一用例通过；合并后 typecheck 通过） |
| #70 | 流程设计器去连线模式、键盘删除与画布拖拽体验 | 已合并 `61c418a`（分支 `4a90ed1`：Seam A flows 50、Seam B 6 spec 24 项通过，审批拖入渲染 28.7ms） |
| #71 | 生产运行基座与发布管理内置应用 | 已合并 `18cc096`（分支 `901553c`：Seam A release 23 / bootstrap 15、Seam B release-manage 5 与菜单/桌面/主题/流程相关回归通过；合并后 typecheck 通过） |
| #72 | 阿里云环境引导与上线验收 | 已完成（含评审修复合并 `aab4ce8` 及实测修复至 `74aaf2e`；测试/生产环境均已部署最终版本 `20261223-011912-74aaf2e`） |

- **#72 阿里云上线与实测验收记录（2026-12-23）**：Ubuntu 24.04 主机完成低内存 MySQL 8.0.46（独立库 `lingcraft_test`/`lingcraft_prod` 与最小权限账号）、Nginx、UFW（仅 22/80/443 公网开放）、systemd 模板服务（`lingcraft-test`/`lingcraft-prod`，日志/运行目录独立）、`lingcraft-deploy` 密钥 SSH 与零通配符 sudoers wrappers 安装。两库均导入主数据（用户 11,925、部门 551、`sys_user_dept` 17,937），管理员改用独立强随机口令。真实链路实测通过：开发机远程打包发布到测试、跨机提升（promote）测试→生产、本机版本切换（`systemd-run` 解耦、切换期间短暂断连自动重试、失败自动回滚、不回滚业务库）、非当前版本物理删除（拒绝删当前版本）、跨版本硬链接去重（实测独占约 18 MB / 总 113 MB）与 `dedupe` 复核。SSL 使用 lego TLS-ALPN-01 为两个域名签发 Let's Encrypt 90 天证书并启用每周自动续期 timer（`lego renew` + Nginx reload + `ssl-meta.json`/`sys_deploy_env.cert_meta` 同步），续期脚本手动实测 `Result=success`。真实浏览器（Playwright + 受信 HTTPS + 域名 SNI）验证：发布管理页权限/本机视角/包台账正确、用户管理 11,925 总数约 255ms 渲染、服务端切版本后底部出现「新版本发布，请刷新」且点击刷新携 `_v=<releaseId>` 跳转并消除提示。截图存于仓库外 `D:/workbench/release-acceptance-screenshots/`。
- **#72 公网访问限制（ICP 备案拦截，非应用缺陷）**：该阿里云中国大陆 ECS 尚未对 `lingcraft.xiegaojun.cn` / `test.lingcraft.xiegaojun.cn` 完成 ICP 备案，境内公网访问出现运营商/机房拦截（80 端口返回 `Server: Beaver` 403；443 端口按 SNI 在 ClientHello 后重置连接；无 SNI、其他 SNI 与服务器自测均正常，境外来源 HTTP/2 200）。项目不做任何绕过备案拦截的配置；完成阿里云 ICP 备案后公网域名 HTTPS 即可直接访问。当前证书签发/续期选用 TLS-ALPN-01（不依赖 80 端口 HTTP-01）。Windows 开发机远程发布 SSH 通道已改为 `ssh2@1.17.0` 纯 JS 直连（凭据仅内存使用，无需 `SSH_BIN`），主机指纹按 TOFU 持久化到 `sys_deploy_server.host_key_fingerprint`，指纹变化会拒绝连接，需人工核对后重置；远端路径由 `REMOTE_RELEASE_BASE_DIR` / `REMOTE_RELEASE_STATE_ROOT` 指定（默认 `/opt/lingcraft`、`/var/lib/lingcraft`），与本机路径配置隔离。

- **v4 评审与全量验证记录（合并前）**：`review/v4-fixes` 完成两轴评审全部 P0/P1 修复（包内打包器惰性解耦与生产模块零打包器/tar 依赖、wrapper root 执行与零通配符 sudoers、跨版本硬链接去重与独占字节统计、远端轮询容错不误写 failed、磁盘 <3GB 后端拦截、真实预检与 `/api/health` 探活、DB 恢复停服导入 utf8mb4 与失败保底重启、schema 预检先于备份+备份轮转 5 份+7 表快查、用户/批量删除/移动事务原子性、选人边界与缓存隔离、测试 seam 纯净与 `test:scripts`、裸色棘轮防绕过、流程顶层窗口键盘守卫）。合并后全量验证：typecheck/lint/format/build 全过；`test:scripts` 3 文件 19 用例全过；Seam A **95 个测试文件全部通过**；Seam B 全量 159 过 + 1 例因树父节点子孙 `.el-tree-node__content` 匹配导致 strict-mode 冲突，修为 `:scope >` 后与 `file.spec.ts` 连跑 10 项通过（对比度 4.79–15.54 均 ≥4.5）。含发布模块自包含包实测：解包独立目录、空 `-test` 库、`RELEASE_TEST_MODE=false` 首次启动 7.18s 登录成功，`/auth/me`、`/api/health`、`/api/release/context`、`/api/release/overview` 全部 200 `code=0`。
- **本地开发库结构治理已执行（2026-12-23）**：先出示预检报告与首份备份，再经 `db:harden --apply` 自带新备份后执行。治理前后 `sys_user` 11,925（distinct id 11,925）、`sys_dept` 551、`sys_user_dept` 17,937 完全一致，硬错误与非法时间为 0，备份位于 `D:\workbench\backups\lingcraft\`（仓库外）。

- **v4 收尾 `/retro` 环境护栏改进（2026-12-23）**：打包器新增 `prepareReleaseBuild`（`build:true` 先清空 `server/dist`、跑 `pnpm typecheck` 再 `pnpm build` 并写 `.build-meta.json` 源码摘要戳；`--skip-build` 与 `build:false` 强制核验摘要戳与 releaseId，拒绝旧 dist 冒充新源码）；`pnpm lint` 新增 `scripts/check-deploy-files.mjs`（deploy 零 CR、sudoers 零通配符、systemd `NoNewPrivileges=false`）与 ESLint `@typescript-eslint/no-restricted-imports`（`server/app/**` 禁静态 import `**/scripts/**` 与 `tar`，`import type` 放行），并由 `prepare` 自动安装秒级 pre-commit 钩子 `scripts/install-git-hooks.mjs`；新增原子合并收尾脚本 `scripts/orchestrate/merge-ticket.mjs`（含 `--use-current-merge` 冲突解后模式，逐步失败即停、状态文档单独 commit 后才关票）；`CODING_STANDARDS.md` 去重令牌规则并新增「远程发布与运行时边界」约定，`orchestration-playbook.md` 去除 v3 硬编码并接入合并脚本，`04-runtime-layout.md` 新增 §12 Windows 开发机远程运维守则与 `AGENTS.md` 指针。

- #68 落地口径：主色 `light-*` 阶梯恢复真实色阶，新增 `--lc-signal-text`（浅 `#9c5800`）/`--lc-signal-soft-solid` 等令牌；`check-css-tokens.mjs` 新增裸色棘轮基线 `scripts/css-color-baseline.json`；资源管理器默认 `pageSize=50`（「文件管理」页签仍默认 10）；`desktopPrefs` 新增 `sortBy='custom'` 与 `customOrder`（`sys_user_setting.desktop_custom_order` JSON 列启动幂等补列）。
- #70 落地口径：流程设计器移除左侧「连线」模式按钮及 `edgeMode` 死逻辑，统一为从节点锚点拖拽连线（`connectFlowNodesByAnchor` helper 真实鼠标拖拽锚点，连线创建后自动选中编辑按钮名，规则拦截原因写入 `flow-designer-hint`）；键盘 Delete/Backspace 复用 `deleteSelected()`，仅在根容器可见、`.app-window` 未隐藏/最小化、`pointerInsideDesigner` 为真且事件目标非输入框/可编辑区时拦截；调色板 `dragover` 显式 `dropEffect='move'`、`drop` 先 `preventDefault`。

## v3 实施（/implement-spec #44，已完成 22/22，2026-12-21 收尾）

- Spec：Issue #44（按钮与权限重构、表单/流程/视图/看板设计升级、桌面分组与回收站）；子票 **#45–#66（22 张）**，均为 #44 原生 sub-issue、`ready-for-agent`、原生 blocked-by。
- 文档/ADR（初版 `83c7dda`，票 #66 收尾同步）：`GLOSSARY.md`（v3 术语：按钮定义目录/内联自定义按钮/固定按钮/资源管理器页签等）、ADR-0006（浅色「暖石纸白」+ primary 主色修复口径 + #45 实施备注）、ADR-0011（按钮与权限模型 v3 + 实施备注）、ADR-0012（表单设计器重做 + 实施备注）、ADR-0013（流程 DSL v3 + 实施备注），并修订 0003/0004/0007/0009/0010 实施备注；`docs/agents/component-audit.md` 归档并标注验收状态；`docs/agents/form-create-parity.md` 顶部退役指针复核确认。
- 已全部完成并合并（22/22；#45–#66 均已关闭）：

| 票 | 内容 | 合并提交 |
|---|---|---|
| #45 | 桌面壳 v3 与主题修复（标签栏并入标题栏、移除列表显示方式、图片图标去磁贴底色、`--el-color-primary` 映射 `--lc-signal`） | e888641 |
| #47 | 固定按钮权限底座（标准按钮常量、内置应用固定按钮目录/同步/迁移/后端按钮码校验；旧按钮管理暂保留） | 06c2487 |
| #48 | 管理端权限显隐与清理（移除按钮管理应用/菜单按钮配置、内置应用按钮显隐、角色编辑子标签、菜单图标「口」缺字换行修复） | 2d8a5d0 |
| #56 | 表单组件审计清单（`docs/agents/component-audit.md`：110 项，46 原生 / 64 自定义；`form-create-parity.md` 标注退役） | ddb3874 |
| #57 | 表单 rule 契约、服务端适配与旧表单自动转换（`form_def.rule` 存 `{rule, option}`；扩展键 `props.lcHidden/lcComputed/lcProps`、`$FNX:` 事件、`control`） | 482cd29 |
| #58 | 表单设计器原生重做（`@form-create/designer` 完整原生界面、原生表单配置嵌入 LingCraft 项、组件栏原生+LingCraft 组件；续跑完成） | 0d960bd |
| #59 | 表单运行时切换 `@form-create/element-ui` 与能力适配（脚本 `$inject{api,ctx,self,args}`、control、子表单/表格表单、审批/草稿/权限外壳保留） | 75c21eb |
| #60 | 视图标准按钮与导入/导出/导入模板（服务端 xlsx 用 exceljs；批量删除共用删除权限；单表单导入全量校验整批新增；模板地址配置） | 9aa21d5 |
| #51 | 全局列表与选择弹窗分页默认每页 10 条（前后端默认同步 10，选项 10/20/50/100 不变；文档同步） | 6259961 |
| #53 | 文件管理页内双页签与跨文件夹全局搜索（`GET /api/files/search` 返回 `{list,total,page,pageSize}` 含 `folderPath/folderName`；两页签独立状态、切回刷新；页签 2 暂同布局） | ae6a8e6 |
| #61 | 视图自定义按钮内联与共享事件配置（事件弹窗 `web/src/components/EventConfigDialog.vue` + 统一导出 `web/src/components/event-config/index.ts`、`web/src/utils/event-script.ts`，仅 `click`/`async function onClick($inject)`、`$inject={api,ctx}`；权限码 `menu:<menuId>:custom:<按钮键>`；旧视图自定义按钮启动迁移；内联按钮授权暂复用 `sys_button` 行 `custom:view:<viewId>:<key>` 并已从旧目录过滤，待 #66 清理） | 53ad9d5 |
| #63 | 流程 DSL v3 服务端与引擎（节点仅 start/approval/end、`version:3`、出线即审批按钮 `button:{name,icon?}` + 边 `cc`、按目标节点流转、沿边抄送、旧定义拒存 `legacy/legacyMessage`、在途实例按快照走完；详情 v3 `actionButtons` 为节点出线快照 `{edgeId,targetNodeId,targetNodeName,targetNodeType,name,label,icon,visible,buttonId:null,code:null}`，`rejectButtons/rejectTargets` 为 `[]`，`approve/reject` 同义按 `edgeId` 流转；`/api/flows/options` 不再返回 `buttons`） | 7910f73 |
| #64 | 流程设计器重做与运行时审批按钮适配（LogicFlow 仅 开始/审批/结束、单向箭头连线、线上显示按钮名、选线编辑按钮名称/图标/抄送；详情抽屉按出线快照渲染审批按钮并按 `edgeId` 流转；旧定义重设计警示；flow/flow-buttons/workbench/todo-widget 等 E2E 适配） | f451b1a |
| #46 | 桌面分组（`desktopPrefs.groups: [{ id, name, icon, iconType: 'text'\|'element'\|'image', sort, menuIds }]` 存 `sys_user_setting.desktop_groups` 并校验/旧库补列；右键新增分组弹窗、分组图标进网格参与默认/名称/类型排序、拖应用入组（单归属/移动）、分组面板（双击/拖出/右键移出）、分组打开/编辑/删除、图片图标无底色；无权限菜单隐藏） | 0b61cf4 |
| #52 | 工作台搜索/重置按钮与五页签服务端分页（`/api/flow-center/{todo,done,started,cc}` 统一 `{ list, total, page, pageSize }` + `page/pageSize`（默认 10，非法 400）+ `keyword`；顶部 搜索/重置 按钮、切页签保留关键词；操作后刷新当前页与计数；待办浮窗 `pageSize=100` + `total` 徽标） | a9511bf |
| #54 | 文件管理资源管理器页签（Windows 大图标网格文件夹优先、后退/前进/上一级+面包屑+搜索、左侧文件夹树、双击进入、右键菜单/工具栏（上传/新建文件夹/重命名/移动/删除/复制地址/下载）、排序菜单 name\|date\|size（服务端 `GET /api/files` 与 `/search` 支持 `sort=name\|date\|size`）、独立导航历史、切回刷新；testid：`file-explorer-panel`/`explorer-grid`/`explorer-folder-item`/`explorer-file-item`/`explorer-back|forward|up-btn`/`explorer-crumb`/`explorer-context-menu`；偏差：修改日期按 `createdAt` 排序） | 38581f7 |
| #62 | 表单组件对齐与审计修复（按 `component-audit.md` §5.5 收口：`lcButton` 与表单级 `buttons` 内联自定义按钮 `props.key` + `on.click`/`events.click`（`$FNX:`，`$inject={api,ctx}`），权限码 `menu:<menuId>:custom:<key>`，内部定义行 `custom:form:<formId>:<key>` 不进旧目录、表单级配置行 `ownerType=form` 进角色树；旧 `sys_button` 自定义引用启动幂等迁移与授权迁移；原生适配修复 upload/fcEditor 清洗薄封装/signaturePad/树×穿梭×级联默认键/dateRange 类型与 format 补全/colorPicker 格式/inputNumber 精度 0-4；业务组件配置面板补齐、嵌套表格表单配置 `LcSubFieldsConfig`、`tableForm` `copyable`、布局模板 `lcCol3/lcCol4/lcTable43`；分组 E2E 适配补齐） | f754ded |
| #65 | 看板自定义图表数据源与 JSON 变量（custom 图表配置顶层 `formId`+`filters`（15 运算符）+ `custom: { option, variables?, fields?, sort?: {field, order}, limit? }`（limit 1-1000 默认 1000）原始行 `rows/count`；变量 `variables: { 名: "FUNC(...)" }` 白名单函数 `PLUCK/DISTINCT/SUM/AVG/MIN/MAX/COUNT/SORT/LIMIT/GET` + 内置 `$rows/$count`；占位符 `${变量名}` 整值替换真实类型、子串插值，内置及别名 `${rows}/${count}`，保留名 `rows/count`；服务端求值不执行 JS；数据/预览返回 `{ chartId, type:'custom', value:null, rows, count, option }`（count 为筛选匹配总数），无数据源无变量时维持旧形状；偏差：子表单/表格表单字段不可作数据源、排序空值按 MySQL 语义） | 28b2752 |
| #49 | 用户角色表格选择器与组织架构用户弹窗（共享 `web/src/components/RoleTable.vue`（batch/pick 双模式）、`UserTable.vue`（manage/dept 双模式）、`RoleTablePickerDialog.vue`、`web/src/views/user/UserFormDialog.vue`（`prefillDeptId`）、`web/src/views/org/DeptUsersDialog.vue`；`GET /api/users` 增 `deptId`（含兼任部门，非法 400）与 `parseIdFilter`；`PermissionService.assertUserManageOrOrgUserPermission`：`org-manage`+固定按钮 `user` 可读用户列表/options 并新增用户，其余操作仍按用户管理固定按钮校验；`RoleEditor` `saved` 回传 `RoleItem`；偏差：选角色弹窗读 `/api/roles` 仍需 `role-manage` 权限、被引用角色删除依赖后端拒绝提示） | 46a8e81 |
| #50 | 个人中心身份证设置（`GET/PUT /api/profile` 增 `idCard: string \| null`，复用 `parseIdCard`（空存 null、x→X、非法 400「身份证号格式不正确」）；个人中心表单复用 `isValidIdCard`；`/api/auth/me` 不变） | 7cf95e5 |
| #55 | 回收站（新增内置菜单 `recycle-bin`（内置菜单 12→13，固定按钮 `restore`/`purge` 走 `menu:<menuId>:restore\|purge`）；业务表与 `sys_file` 增 `deleted_by`/`deleted_at` 系统列 + 启动迁移/历史回填（`sys_file` 无 `updated_by` 用 `uploader_id`/`updated_at` 回填；`sys_file.folder_id` 改可空表示根目录）；按删除人隔离的回收站接口 `/api/recycle/records*`、`/api/recycle/files*`（含 `restore-all`/`purge-all`；读需 `recycle-bin` 菜单，写另需按钮权限），彻底删除=物理删业务行 / 删 `sys_file` 行+磁盘文件；页面 `web/src/views/recycle/RecycleBinView.vue` 数据/文件两页签、分页 10、强二次确认；偏差：已软删表单下记录也列出、废弃头像进入本人回收站） | b10458f（+E2E 竞态修复 d4714f0） |
| #66 | 文档收尾与旧按钮目录清理：移除 `GET /api/buttons` 旧列表、`ButtonService.listButtons/listAllButtons` 与 `grant-options.buttons` v1 字段，前端 `fetchButtonCatalog` → `fetchButtonDefinitions`；`/api/buttons/catalog` 定为按钮定义只读目录（标准按钮 + 兼容旧定义，排除 `app:*` 与内联内部定义行）；启动幂等清理无引用的旧自定义按钮定义（被按钮配置/角色授权/视图表单 JSON/流程 v2 定义与实例快照引用的保守保留）；连接 collation 统一 `utf8mb4_unicode_ci` 修复 MySQL 8.0.33 派生标题筛选 1267；README/GLOSSARY/ADR/component-audit/implementation-status 同步；全量验证通过 | f86e6fd |

- 验证状态（2026-12-21 #66 收尾）：`pnpm typecheck`、`pnpm lint`、`pnpm format:check`、`pnpm build` 通过；全量 Seam A **85 个测试文件 / 468 个用例全部通过**（按 area 串行分批：`test/buttons+bootstrap+menus+roles` 24 文件 96 用例；`test/views+forms` 30 文件 174 用例（其中 view-menu 1 处按钮顺序断言按目录排序适配后通过）；`test/flows+dashboards+files+depts+users+auth+profile+recycle+settings` 等 31 文件 198 用例）；全量 Seam B **37 个 spec / 132 个用例全部通过**（按 spec 分组串行 7 批执行；修复 `form.spec` 遗留的内置菜单 13→14 桌面图标计数断言，按钮夹具改用 `/api/buttons/catalog` 与 `buttonDefinitionByCode` 辅助）。此前合并时记录：#55 合并时 Seam A recycle 12、files 18、menus 38、forms 113、profile 12、buttons 6、roles 41、bootstrap 10 通过；Seam B recycle-bin+desktop 25、file+profile 10、menu-button 3 通过。#50 合并时：Seam A profile 12/12；Seam B profile.spec 3/3。#63 合并时：Seam A flows 11 文件 49 项通过。#61 合并时：Seam A views 60/61（1 为本机 collation 既有失败，已由 #66 修复）、roles 41/41、buttons 6/6；Seam B view-script 2、view-enhancements 3、view-io 4、view 3、role-permission-tree 2、menu-button 共 17 项通过。#53 合并时：Seam A files 17/17；Seam B file.spec 4/4。#51 合并时：Seam A menus 38、users 29、roles 41、depts 16、forms 105、views 57/58、buttons 6、dashboards 25、files 15、flows 63 通过；Seam B list-enhancements/roles/org-user/workbench/form-pickers/view-sources 15 项通过。#45 合并时：Seam A settings 7/7；Seam B desktop/theme/settings/menu-icons 24/24，受影响 dashboard/flow/form-enhancements/view 20/20。
- 本机已知环境失败（已由 #66 修复）：`server/test/views/view-enhancements.test.ts` 派生标题等值筛选在 MySQL 8.0.33 报错 1267——连接 collation（`utf8mb4_general_ci`，mysql2 默认）与表 collation（`utf8mb4_unicode_ci`）不一致。修复：`server/config/config.default.ts` 的 `orm.charset` 与 `server/test/helpers/database.ts` 的连接选项统一设为 `utf8mb4_unicode_ci`（与业务表受控 DDL、测试库默认排序规则一致），未改 SQL 语义；view-enhancements 13/13 及全量 Seam A 通过。
- 下一步：v3 全部 22 票完成并合并入集成分支 `feat/lingcraft-oa-v1`；无阻塞前沿。集成分支本地领先 origin（未 push），后续由用户按需 push / `/pr` / 合入 `main`。
- 已知过渡破口 / 遗留（已收口）：
  - 旧按钮目录（#66 收尾）：移除旧目录列表/写接口与 `grant-options.buttons`；`/api/buttons/catalog` 保留为按钮定义只读目录；内联自定义按钮内部定义行（`custom:view:<viewId>:<key>` / `custom:form:<formId>:<key>`）与 `sys_menu_button` 配置行继续复用授权管线；无引用的旧自定义按钮定义启动清理（仍被配置/授权/视图表单 JSON/流程 v2 定义与实例快照引用的保守保留）。
  - 模板三列/四列/4×3 按审计退役；旧设计器配置/事件/JSON 弹窗已按 #58/#62 原生能力收口（实施结果见 `docs/agents/component-audit.md` 与 ADR-0012 实施备注）。
  - 续做环境（2026-12-21 起在 D: 机继续）：仓库 `D:/workbench/OA/LingCraft-OA`，worktree 根 `D:/workbench/OA/LingCraft-OA-wt`，续做游标 `D:/workbench/OA/LingCraft-OA-wt/PROGRESS.md`（仓库外）；该机 Node v24.8.0（无需 PATH export）、MySQL root/123456、`gh` 需 `HTTPS_PROXY=http://127.0.0.1:7890`（`git fetch/pull/push` 加 `-c http.proxy=http://127.0.0.1:7890`）。

### v3 已知取舍与遗留风险（汇总）

- **旧按钮目录清理结论（#66）**：**删除/移除**：`GET /api/buttons` 旧目录列表接口、`ButtonService.listButtons/listAllButtons`、`GET /api/roles/grant-options` 的 v1 兼容 `buttons` 字段、前端旧 `fetchButtonCatalog` 调用（重命名 `fetchButtonDefinitions`）；启动幂等清理**无引用的旧自定义按钮定义**（`type=custom` 且非内联/非内置，典型为迁移完成后的旧目录自定义按钮）。**保留及理由**：`GET /api/buttons/catalog` 作为按钮定义只读目录（表单/视图设计与运行时解析标准按钮定义与兼容旧配置所需：标准按钮 16 个、旧 v1 菜单默认按钮、尚未清理的旧自定义按钮；排除内置应用专属定义 `app:*` 与内联自定义按钮内部定义行 `custom:view|form:*`）；`sys_button` 表作为按钮定义存储；`sys_menu_button` 配置行与内联内部定义行（复用角色授权与有效权限码管线）；仍被 `sys_menu_button`、`sys_role_button`、视图/表单定义 JSON、流程 v2 `flow_def`/`flow_instance` 快照引用的旧自定义按钮（避免破坏在途旧流程详情、v1 `buttonIds` 授权兼容与历史数据；如需彻底清除请先迁移/删除引用方）。
- **破坏性接口变更**：`GET /api/buttons` 与 `grant-options.buttons` 已移除（前端仅使用权限树 `tree` 与 `menus`）；旧按钮管理写接口/候选项自 #48 起已 404；`/api/menus/button-catalog`、`/api/menus/:id/button-configs` 已 404。
- **旧流程定义**：v2 DSL 不自动转换，打开提示按新模型重新设计；在途实例按快照走完（旧快照详情仍按旧按钮定义解析名称/图标）。
- **旧数据兼容**：旧表单打开自动转 rule JSON（字段列名与记录值格式不变）；v1 默认按钮继续生成（`menu:<menuId>:<action>`）；旧自定义按钮启动迁移为内联并迁移授权到 `menu:<menuId>:custom:<key>`；旧桌面偏好与旧 localStorage 不迁移；v2 `AsyncFunction('api','ctx', code)` 旧脚本由迁移包装为 click 事件函数。
- **连接排序规则（#66 环境修复）**：`config.default.ts` 的 `orm.charset` 与 `test/helpers/database.ts` 统一 `utf8mb4_unicode_ci`，与业务表受控 DDL 和测试库默认排序规则一致，修复 MySQL 8.0.33 派生显示字段筛选 1267 collation mix（MySQL 9 同样通过）。
- **组件与表单取舍**：`docs/agents/component-audit.md` §5.6 的 12 项已知取舍（`select.remote/allowCreate`、`slider.range`、`elTreeSelect.multiple`、`switch.activeValue`、子表单嵌套、`password` 脱敏等）；`vxeTable` 未深度双主题；`FcTdtMapPicker` 有 Key 路径未自动化实测；表单内 ECharts 为静态 JSON 数据源；`form-create-parity.md` 已退役仅作历史记录。
- **票内已记录偏差**：视图资源管理器「修改日期」排序按 `createdAt`（#54）；看板自定义图表（#65）子表单/表格表单字段不可作数据源、排序空值按 MySQL 语义；回收站（#55）已软删表单下记录也列出、废弃头像进入本人回收站；#49 选角色弹窗读 `/api/roles` 仍需 `role-manage` 权限、被引用角色删除依赖后端拒绝；#59/#62 旧记录值格式兼容处理（upload/dateRange 等由运行时适配保持旧格式）；#63 旧快照详情 `rejectButtons/rejectTargets` 为空、`/api/flows/options` 不再返回 `buttons`；标准保存/草稿按钮不按 `save` 权限码过滤（沿用 v2）；用户脚本以当前登录用户权限执行（ADR-0010 可信配置者）；文件软删不立即清理物理文件（进入回收站后彻底删除才清理）。
- **已知取舍补记（/code-review 确认）**：#60 视图导入仅做逐行必填/类型/选项/字段校验规则/业务引用校验，表单字段模型无唯一约束概念，唯一性校验未实现；#58 表单设计器外层仍保留名称/表名输入与返回/保存/预览按钮（未收进原生表单配置）；#52 待办浮窗徽标/展开计数使用分页响应 `total`，列表固定 `pageSize=100` 最多渲染前 100 条。
- **交接信息**：v3 全部子票已合并入 `feat/lingcraft-oa-v1`（#66 合并提交 `f86e6fd`；v3 `/code-review` 修复已合并 `d9c3aea`；集成分支本地领先 origin，**未 push**）；无需额外数据库操作（启动迁移/补列/回填/迁移/清理均幂等，旧库自动处理）；各票 worktree 与分支已清理。

### v3 /code-review 修复与接受项

`/code-review`（fixed point `83c7dda`）后对 v3 的修复提交（分支 `review/v3-fixes`，基于 `feat/lingcraft-oa-v1` `50ee328`，合并提交 `d9c3aea` 已入 `feat/lingcraft-oa-v1`）：

| 提交 | 内容 |
|---|---|
| 74e1373 | A1 工作台草稿删除写删除审计：`FlowEngineService.deleteDraft` 同步写 `deleted_by`/`deleted_at`（与 `FormRecordService.deleteRecord` 一致），草稿删除后进入删除人回收站「数据」页签、可恢复为草稿（`flow_status=none`）或彻底删除；确认文案改为「删除后可在回收站中恢复」；Seam A（`delete-audit`）覆盖工作台删除→回收站可见→恢复仍为草稿→彻底删除物理删除 |
| b4468d0 | A2 表单内联自定义按钮权限上下文：`GET /api/forms/:id` 详情附带 `formMenuIds`（指向该表单的表单菜单 id，升序，`FormService.loadFormMenuIds`）；`FormRuntimeView` 以表单菜单上下文（`customButtonMenuIds`）校验 `menu:<formMenuId>:custom:<key>`，覆盖 `lcButton` 与表单级 `buttons` 两条路径（`resolveButtonDisplay` 支持 `customMenuIds`、运行时上下文提供 `customButtonMenuIds`），从视图入口/工作台草稿等非表单菜单窗口打开表单不再被窗口菜单 id 错配隐藏；视图内联按钮仍按视图菜单；Seam B（`form-script`）覆盖授权用户从视图入口可见可执行、未授权普通用户不可见 |
| 51f0429 | B 未定义 CSS 令牌清理：`--lc-radius-md` → `--lc-radius-sm`，`--lc-accent`/含 hover 边框与图标 → `--lc-signal`，上传链接 → `--lc-brand`，`--lc-bg-subtle`/`--lc-primary` → `--lc-signal-soft`/`--lc-signal`，`--lc-surface-2` → `--lc-surface-sunken`，`--lc-surface-hover` → `--lc-hover-overlay`（选中项 `--lc-signal-soft`）；覆盖 RuntimeFieldControl/RuntimeRichTextField/RuntimeUploadField/RuntimeSignatureField/RuntimeDataSelect/RuntimeLayoutNode/TdtMapPicker/ListPickerDialog/UserFormDialog/OrgManageView；`web/src` 中 `var(--lc-*)` 除局部组件变量 `--lc-cols`/`--lc-gap` 外均已定义 |
| ac32102 | B 前端按钮 helper 与服务端契约对齐：`web/src/utils/button.ts` 补 `permissionActionOf`（`batchDelete` → `delete`）、`standardButtonAction`、`parseInlineCustomButtonCode`、`effectiveButtonCode(menuId|null)` 内联定义行分支与 `menuButtonCode` 别名；`views/form/form-buttons.ts` 删除本地副本仅 re-export（单一实现），FormRuntimeView 改用 `standardButtonAction`；CODING_STANDARDS 同步 helper 路径描述 |
| 848e104 | B 回收站文件列表原始 SQL 参数化：`LIMIT ? OFFSET ?` 经 `rawQuery` 参数数组绑定（`RecycleService.listFiles`） |
| fd85024 | B 菜单默认按钮权限码改用共享 `menuButtonCode(menuId, action)`（`MenuService.ensureDefaultButton`；submit/add/edit/delete 无别名变化，menus/roles 测试通过） |
| a8c5023 | B flow-schema 审批人/抄送人 id 列表严格校验回退：`positiveIntList` 要求 `typeof item === number` 且安全正整数（拒绝 `[true]`/`["1"]`/`[[5]]`/小数/非正数）；Seam A（`flow-def`）补审批人与抄送人非法 id 列表 400 用例 |
| 7562ff0 | C `rule_normalize.ts` 删除 `queryCheckJsonStrings` 中间层，直接调用 `checkJsonStrings` |
| 5191afb | C `ViewService.listRuntimeButtons` 合并 `ownerType=view` 与 `ownerType=menu` 配置行时 `source` 分别标 `view`/`menu`（与类型注释一致）；`ViewDesigner` 内联自定义按钮展示标签不再手拼私有前缀 `custom:<key>`，改为「自定义按钮（<按钮键>）」，并适配 `view-script`/`view-enhancements` E2E 断言 |
| 36bcd94 | D 文档同步：README / implementation-status 个人中心权限口径改为以代码为准（读取资料与头像仅需登录；`PUT /api/profile` / `PUT /api/profile/password` 按固定按钮 `menu:<profileMenuId>:saveProfile` / `menu:<profileMenuId>:changePassword` 校验，仅按钮码不要求菜单权限） |
| d7e2d4c | D 已知取舍补记（README 已知限制 + v3 取舍汇总）：#60 视图导入仅做必填/类型/选项/校验规则/业务引用校验、无唯一性校验；#58 表单设计器外层仍保留名称/表名输入与返回/保存/预览按钮；#52 待办浮窗徽标/展开计数用 `total`、列表 `pageSize=100` 最多渲染前 100 条 |
| 896bf5f | 格式：`server/test/recycle/delete-audit.test.ts` Prettier 格式化 |
| 0c7f8a6 | D 文档同步：README 补 `GET /api/forms/:id` 的 `formMenuIds` 与表单内联自定义按钮按表单菜单上下文校验说明 |
| 341a1be | 测试稳定性：视图入口内联按钮 Seam B 用例切换用户前等待退出登录跳转完成 |
| d9c3aea | 合并 `review/v3-fixes` 入 `feat/lingcraft-oa-v1`（合并校验：`pnpm typecheck`、`lint`、`build`、`format:check` 通过；Seam A 受影响 area 全绿：flows 50、recycle 13、forms 113、views 61、roles 41、menus 38、buttons 7、profile 12；Seam B 定向 `form-script`/`view-script`/`view-enhancements`/`workbench`/`recycle-bin`/`profile`/`form`/`view-io`/`role-permission-tree` 共 35 项 + `view.spec` 3 项通过） |

验证（2026-12-21，分支 `review/v3-fixes`）：`pnpm typecheck`、`pnpm lint`、`pnpm format:check`、`pnpm build` 通过；Seam A 受影响 area 全绿（flows 11 文件/50、recycle 2/13、forms 20/113、views 10/61、roles 7/41、menus 6/38、buttons 4/7、profile 2/12）；Seam B 定向 spec 通过（`form-script` 5、`view-script`+`view-enhancements` 4、`workbench` 7、`recycle-bin` 6、`profile` 3、`form` 4、`view-io` 4、`role-permission-tree` 2）。

接受为已知取舍 / 技术债（评审提出、本次不改）：

- **表单/视图内联按钮迁移与同步重复**：表单 `syncFormInlineButtonConfigs` 与视图 `syncViewButtonConfigs` 逻辑近似（含内部定义行 upsert、配置行同步、角色授权清理），后续可抽共享函数。
- **脚本解析 helper 重复**：`parseButtonEvents`/`parseEventScripts` 与 `escapeRegExp` 在多个模块（rule/flow/view/event-script 等）各有一份近似实现。
- **`openFormFromScript`/`openViewFromScript` 重复**：`FormRuntimeView` 与 `ViewRuntimeView` 各有一份脚本打开表单/视图实现（入口菜单解析已共用 `action-menu-context.ts`），可后续合并。
- **`FormRuntimeView` 脚本正则耦合**：运行时对 `$FNX:`、`function onClick($inject)` 与 v2 派生脚本形态直接做正则识别，与 `utils/event-script.ts` 契约耦合，后续可收回共享适配器。
- **`cloneJsonValue` 重复**：服务端多处各带一份 JSON 深拷贝 helper（未统一到 `server/app/lib/`）。
- **桌面分组图标校验与菜单管理重复**：设置分组图标校验与菜单图标校验（`iconType`/文件域直链/Element 图标名/大小）逻辑重复。
- **`rule_normalize.ts` 体量**：单文件职责较多（原生组件适配、联动、公式、按钮、容器校验等），后续按组件族拆分。
- **控制器权限嗅探**：部分控制器在控制器层读取用户权限判断返回字段/过滤（如视图运行时按钮按 `buttonCodes` 过滤）；权限判断口径已集中到 `PermissionService`，但调用点仍分散，后续可进一步收口。

## v2 实施（/implement-spec #19，已完成）

- Spec：Issue #19；子票 #20–#39（20 张）已全部实现并合并入集成分支（#39 为文档收尾票，随本票合并；票关闭由编排者处理）。#34 拆分的 #40/#41/#42 均已合并并关闭，#34 伞票已关闭（2026-12-19）。
- 术语：`GLOSSARY.md` 已更新（主部门、标签页、待办浮窗、工作台、按钮定义/配置、标准/自定义按钮、子表单、表格表单、弹窗选择器、审批记录组件、数据卡片、指标卡、草稿、隐藏域、带出字段、文件/文件夹/文件管理、设置、主题、用户脚本）。
- 决策：ADR-0006（双主题）、ADR-0007（文件本地磁盘+UUID 直链）、ADR-0008（子表单 JSON 列）、ADR-0009（按钮定义+配置两层）、ADR-0010（自定义按钮/事件执行用户 JS）；文档改动已提交（2535d99）。#39 复核 ADR-0006–0010 与最终实现一致，并在 0006/0007/0008/0009/0010 补充实现备注。
- 进度（20/20 已完成；#34 拆分为 #40/#41/#42：三张拆分票与 #34 伞票均已合并/关闭）：

| 票 | 内容 | 合并提交 |
|---|---|---|
| #20 | 缺陷修复（退出图标/加载动效/自动填充/流程关闭/看板 resize） | 8b64914 |
| #25 | 管理列表通用增强（分页/搜索重置/勾选/批量删除/数据源筛选） | 9553654 |
| #31 | 条件运算符扩展（15 运算符、字段类型白名单、前端值控件、旧配置兼容） | 249a23b（+兼容修复 9f9a475） |
| #21 | 双主题与设置模块（双主题令牌/调色板、设置菜单与偏好 API、桌面偏好迁移） | e033dd4（+修复 7f87ac4） |
| #24 | 桌面待办浮窗（权限/设置门控、共享流程详情抽屉、轮询与用户隔离） | 365ebab（+修复 f638d4c、e4b10c3） |
| #23 | 文件管理（文件域本地磁盘+UUID 直链、日期归档、文件管理页、头像接入） | c2e35d8 |
| #27 | 菜单图标三来源（文字/Element 图标/上传图片，菜单表单+全站渲染） | 1cc4843 |
| #28 | 按钮定义目录、按钮管理改造与菜单按钮配置（内置标准按钮种子/配置存储/默认与级联/兼容迁移） | 2e4f0f7 |
| #29 | 角色权限树与按钮权限语义（聚合按钮配置树、有效权限码、v1 迁移、运行时校验） | b981a8b |
| #22 | 窗口模型改造（默认 1000×600、持久化规则、窗口内标签页、移除虚拟窗口） | 11b30a6（+修复 18734bb，提交审批成功后自动关闭子标签并刷新父列表） |
| #26 | 用户多部门/组织多负责人与拖拽/弹窗选择器业务组件（含身份证、在线、拼音联动） | cf3c5c4（+格式化修复 77725f4，顺带修正 #27 遗留的 menu-icons-legacy 测试格式） |
| #30 | JS 执行器、按钮业务组件与动作 API（表单/视图 api、ctx、自定义按钮执行、组件事件） | ae2f173 |
| #32 | 表单设计增强（流程绑定、草稿/合并提交、审批记录、子表单、隐藏域带出、按钮配置、自动最大化） | 80b0ec6 |
| #36 | 流程设计增强（出线按钮人工分支、退回按钮、数据源筛选、自动最大化） | 922941a |
| #38 | 工作台（流程中心改名、草稿页签、页签内搜索与草稿编辑） | 23c8c66 |
| #33 | 表单设计器复刻（一）（开源缺失字段、布局/辅助组件、组件与表单配置、公式/条件表达式、JSON 导入导出） | 8056bbb（+修复 fe02120） |
| #35 | 视图设计增强（显式 JOIN、字段全量、搜索控件、选择模式、按钮配置） | eb4ff41 |
| #40 | Pro 复刻（二A）：高级表单、数据表格与弹层组件（拆分自 #34） | e460493 |
| #41 | Pro 复刻（二B）：ECharts 10 种与 Mermaid 9 种图表组件 + 共享渲染适配器（拆分自 #34） | aef971f |
| #42 | Pro 复刻（二C）：展示/辅助/布局/模板组件（拆分自 #34） | d1f9c48 |
| #37 | 看板设计增强（新 ECharts 图表、数据卡片、Mermaid 9 种、自动最大化） | ec6bdc9 |
| #39 | Form-Create 复刻差异清单与 v2 文档收尾（README / CODING_STANDARDS / GLOSSARY / implementation-status / ADR 复核） | 2ba3cee（合并 `ticket/39-parity-docs`） |

- 状态：已完成（v2 全部 20 张子票与 #34 拆分票 #40–#42 均已合并；#39 收尾文档完成）。Form-Create 复刻逐项清单见 `docs/agents/form-create-parity.md`；后续维护/增强请从新 issue 出发。

### v2 已知取舍与遗留风险（汇总）

- **Form-Create 复刻**：开源 40 项（已复刻 37 / 部分 3 / 未纳入 0）+ Pro 新增 63 项（已复刻 31 / 部分 28 / 未纳入 4）= 103 项（已复刻 68 / 部分 31 / 未纳入 4），逐项状态与偏差见 `docs/agents/form-create-parity.md`。
- **主要取舍**：表格表单族采用我方自定 schema（`subFields`/`rowConfig`/`nestedSubFields`/`nestedRows`）；表单内 ECharts 为静态 JSON 数据源（看板侧为表单聚合）；`lcTable` 为简单网格不支持 `colspan`/`rowspan`；`richText` 简化 contenteditable 编辑；`custom` 规则仅正则；`fcDataSelect` 基于字段 `options`；`vxeTable` 未深度双主题；`fcSlot`/`fcJson`/`fcDynamicRender`/`elFormItem` 未纳入；Pro 整站能力（表单列表/模块/权限/主题体系、可视化事件流、数据源/变量系统等）不整体照搬。
- **遗留风险**：`FcTdtMapPicker` 有 Key 选点路径已实现但未纳入自动化实测（E2E 仅覆盖无 Key 禁用占位）；文件软删不清理物理文件、无回收站，`FILE_STORAGE_DIR`（默认 `server/uploads`）需纳入备份；外链跨域嵌入失败只能超时回退（见 README「已知限制」）；用户脚本按 ADR-0010 视为可信配置者，脚本以当前登录用户权限执行。

## v2 /code-review 修复与接受项

`/code-review`（2026-12-20）后对 v2 的修复提交（分支 `review/v2-fixes`，合并提交 `fefa554` 已入 `feat/lingcraft-oa-v1`）：

| 提交 | 内容 |
|---|---|
| ff6a1e6 | A1 富文本/HTML 节点清洗改用 DOMPurify（移除可被 `<svg/onload>`、`<img/src=x/onerror>` 绕过的正则 `safeHtml`）；Seam B 断言恶意 payload 不执行且不残留事件属性 |
| 27ebe6b | A2 `time` 字段运算符白名单对齐票 #31：服务端 `condition_value.ts` 与前端 `view-rules.ts` 均归入数字/日期类（eq/ne/gt/gte/lt/lte/between/isNull/notNull），Seam A 视图筛选用例覆盖 |
| bf280ba | A3/A4 脚本动作 API：`openView(target, params?)` 传递 `recordId`/`readOnly` 窗口参数（视图加载后直接打开记录编辑/只读子标签）；`openForm(target, params?)` 入口菜单按目标表单解析（`web/src/views/form/action-menu-context.ts`：显式 `permissionMenuId` → 当前入口（同表单且具备写权限）→ 表单菜单 → 具备 add/edit 按钮权限的视图菜单 → null 由服务端拒绝；表单/视图运行时脚本共用）；Seam B 覆盖跨表单有/无菜单与 openView 编辑/只读 |
| ee1d58e | A5 工作台草稿菜单上下文：`GET /api/flow-center/drafts` 返回 `permissionMenuId`（优先表单菜单，其次 `menu:<menuId>:edit` 的视图菜单）与 `submitMenuId`（优先表单菜单，其次 `menu:<menuId>:submit` 的视图菜单），无则 null 不绕过校验；`FlowCenterView` 打开草稿随标签参数传递；Seam A（flow-drafts）+ Seam B（workbench：非管理员仅视图菜单保存草稿→继续保存→提交审批） |
| ee9c00c | B1 E2E 共享辅助去重：form-charts / form-pro-components / form-v2 / view-enhancements / form-script / view-script / file / form-display-components 统一从 `e2e/helpers.ts` import（`clickPaletteExact`、`openDesignerForNewForm`、`openRuntimeMenu`、`openSettingsWindow`、`toastOf`、`flattenLayout`/`LayoutNode`、`orderFields` 新增 `withEnhancedFields` 选项）；`profile.spec.ts` 改用 `adminSession`/`apiGet`/`apiPost` |
| 72e5d49 | B2 服务端测试 `dropBusinessTables` 提取到 `server/test/helpers/database.ts`，9 个 v2 表单测试改为 import |
| 5202057 | B3 `isPlainObject` 统一由 `server/app/lib/validation.ts` 导出，chart.ts / mermaid.ts / dashboard-schema.ts（及 flow-schema.ts）复用；前端 `chart-config.ts` 保留本地副本不新增第三份 |
| cb1cd11 | B4 权限码/原始查询共享 helper：`button_grants.ts` 导出 `menuButtonCode`/`effectiveButtonCode(menuId\|null)`（ViewService、流程草稿解析复用；前端 `form-buttons.ts` 同名 helper 替换 FormRuntimeView 与 action-menu-context 手拼）；`raw_query.ts` 导出 `rawQueryRows` 替换 `FormOptionService.resultRows`（及 listDrafts） |
| 7ad38e4 | C 文档同步：README（文本类运算符超集措辞、`time` 运算符、`openForm`/`openView` 参数语义、草稿菜单上下文、`submitButton` 语义、标准保存/草稿按钮不按 save 权限过滤、DOMPurify 清洗）、GLOSSARY（看板 _Avoid_ 仪表盘 与图表类型 gauge「仪表盘」歧义说明）、CODING_STANDARDS（共享 helper 与安全渲染口径） |
| 6d2c92f | E2E 跨表单 openForm 用例清理创建的用户与角色残留（保持测试库基线） |
| fefa554 | 合并 `review/v2-fixes` 入 `feat/lingcraft-oa-v1`（合并校验：typecheck / lint / build / format:check、Seam A 全部受影响 area、Seam B 100 项通过） |

接受为已知取舍 / 技术债（评审提出、本次不改）：

- **前后端镜像校验重复**：图表/展示节点/公式等前后端校验约 900 行镜像实现，与公式 tokenizer 双份（前端 `utils/formula.ts` 与服务端公式校验各一份），存在漂移风险；后续可抽取共享 schema/tokenizer 包统一。
- **`resultRows` 旧副本**：`FormOptionService` 已改用 `rawQueryRows`；个别 service 内仍有内联 `Array.isArray(result.rows) ? result.rows : []` 旧写法（历史遗留，改动相关代码时顺带替换）。
- **术语歧义**：GLOSSARY 看板 _Avoid_「仪表盘」与图表类型「仪表盘」（`gauge`）同名，已在 GLOSSARY 注明后者仅指图表组件类型。
- **Form-Create 复刻**：Pro 新增 63 项中 31 项为部分复刻（详见 `docs/agents/form-create-parity.md`）。
- **图表表单组件数据源**：表单内 ECharts 图表为静态 JSON 数据源（看板侧才是表单聚合）。
- **数据卡片趋势**：趋势取最新值/sparkline/环比，不保存历史快照。
- **标准保存/草稿按钮权限**：不按 `menu:<menuId>:save|saveDraft` 权限码过滤（兼容 v1 非管理员保存；写记录仍校验入口菜单/按钮权限），README 已说明。
- **文本类运算符**：保留 v1 文本比较运算符（gt/gte/lt/lte/between）且新配置同样可用，为旧配置超集（README 已更新措辞，避免「仅旧配置」误导）。
- **旧桌面偏好**：旧 localStorage 桌面偏好不迁移，回退默认值。
- **`submitButton` 语义**：`visible=false` 隐藏标准「保存」按钮，`text` 覆盖保存按钮文案（提交按钮沿用按钮配置/默认「提交」；#88 已移除合并保存提交）。
- **审批记录接口**：`GET /api/flows/records/:formId/:recordId/detail` 仅需登录（与表单记录运行时读取规则一致，不额外校验菜单/按钮权限）。
- **Mermaid 源码**：服务端不解析语法，仅保存与安全 JSON 校验，非法源码由前端显示错误态。

## 已完成（全部 17 张票已合并进集成分支并关闭）

| 票 | 内容 | 合并提交 |
|---|---|---|
| #2 | 工程骨架与登录到桌面（walking skeleton） | 6fe3074 |
| #3 | 桌面壳与窗口管理器 | b663996 |
| #4 | 菜单管理与按钮管理 | aca0464 |
| #5 | 组织架构与用户管理 | 71a7b5f |
| #6 | 角色管理与权限生效 | 1c4de43 |
| #8 | 表单设计器、建表与表单运行时 | b013196（+依赖修复 9f5bdcc） |
| #9 | 表单受控演进 | 86a80e1 |
| #10 | 表单业务组件 | ca3985a |
| #11 | 视图设计器与单表单视图运行时 | 6292d6d（+E2E 适配 6542a47） |
| #12 | 视图组合表单与自定义 API 数据源 | 1670560 |
| #13 | 流程设计器、最简审批与流程中心 | b060049 |
| #14 | 审批人类型、或签/会签与条件分支 | 42ba692 |
| #15 | 驳回与退回线、转交、撤回、重新提交 | 34260c5 |
| #16 | 抄送节点与「抄送我的」 | b0ee850 |
| #17 | 看板设计器、看板运行时与看板菜单内容类型 | 179c8cb |
| #7 | 个人中心 | 135ab36 |
| #18 | 视觉打磨（原票写液态玻璃；按新哑光方向重写 prompt） | ce50c97 |

另：`8b73417` 为用户视觉改版（**实体哑光控制台**、琥珀高亮、任务栏应用搜索、无顶栏、Dock→任务栏）——设计方向已从 spec 的液态玻璃改为哑光控制台；后续 UI（尤其 #18）按此为准。基础文档提交 `faf2ef3`（AGENTS.md / GLOSSARY.md / docs/agents / docs/adr）。

## 集成分支收尾：两轴 code-review 修复（Standards + Spec）

`/code-review`（2026-12-18）后的修复提交（均在 `feat/lingcraft-oa-v1`）：

| 提交 | 内容 |
|---|---|
| 3837af7 | 流程 DSL 规范命名：`multiMode` 为 `or`（或签，默认）/ `and`（会签）；审批人/抄送人类型 `user`（兼容旧版输入别名 `any`/`all`/`users` 并规范化为规范值；运行时同样兼容旧实例快照）；设计器新节点默认或签 |
| 4df541f | 审批引擎幂等竞态：提交审批（记录 `flow_status` 原子占位）、同意/驳回/转交（待办 CAS 认领 + 实例 CAS 推进）、撤回（实例 CAS）均改为原子条件更新，并发重复请求不会重复建实例/待办/审批历史（新增并发幂等测试） |
| d01718f | 按钮权限绕过修复：记录写接口（新增/更新/删除）必须携带 `X-Menu-Id`（admin 绕过）；表单菜单入口需该菜单权限，视图菜单入口还需对应按钮权限码且视图数据源须为该表单，入口不匹配 403；`FormRuntimeView` 写记录按窗口菜单上下文携带 `X-Menu-Id`；「提交审批」按钮按 `menu:<menuId>:submit` 按钮权限显示 |
| 203edea | 个人中心接口去掉额外的 `profile` 菜单权限断言（仅需登录且只能操作本人；菜单图标仍由 `/api/menus/mine` 按菜单权限过滤） |
| 7b73aa1 | 用户选择器改为按部门分组的树形选择（`/api/form-options/users` 新增 `userTree`，部门分组节点不可选，未归属部门的启用用户归入「未分配部门」分组；运行时改用 `el-tree-select`） |
| 本文档提交 | 更新交接文档与 README（补充跨域 X-Frame-Options 检测的已知限制） |

未在本次修复范围内（接受为已知取舍 / 限制）：Standards 评审中的若干判断性重复（judgement-call duplications，不改）；外链跨域嵌入失败检测受同源策略限制（已在 README「已知限制」说明）。

## 剩余票（历史记录：已全部完成）

以下为收尾前的剩余票清单（#12–#18、#7），均已按顺序完成、合并并关闭，保留作历史记录：

| 票 | 内容 | 依赖 | 状态 |
|---|---|---|---|
| #12 | 视图组合表单与自定义 API 数据源 | #10, #11 | 已完成（1670560） |
| #13 | 流程设计器、最简审批与流程中心 | #6, #8 | 已完成（b060049） |
| #14 | 审批人类型、或签/会签与条件分支 | #5, #6, #13 | 已完成（42ba692） |
| #15 | 驳回与退回线、转交、撤回、重新提交 | #13 | 已完成（34260c5） |
| #16 | 抄送节点与「抄送我的」 | #13 | 已完成（b0ee850） |
| #17 | 看板设计器、看板运行时与看板菜单内容类型 | #8 | 已完成（179c8cb） |
| #7 | 个人中心 | #3 | 已完成（135ab36） |
| #18 | 视觉打磨 | 多个 UI 票 | 已完成（ce50c97） |

## 每票编排流程（/implement-spec 约定，历史记录）

> 持久化经验（拆票、token 纪律、长命令规则、合并检查、worktree 清理）见 `docs/agents/orchestration-playbook.md`。

1. worktree：`git worktree add <WT_ROOT>/ticket-NN -b ticket/NN-slug feat/lingcraft-oa-v1`（旧机 `WT_ROOT=F:/LingCraft-OA-wt`，新机按盘符自定）。
2. 后台启动**实施子代理**（fresh context）：prompt 指向 `gh issue view NN` + `GLOSSARY.md` + ADR + 现有代码/README；调用 Skill `tdd`；只测两个 seam；带 token 纪律；不得 push / 改 issue / 直接合并；完成前 `git merge feat/lingcraft-oa-v1`。
3. 后台启动**合并子代理**（主仓库 `F:/LingCraft-OA`）：`git merge --no-ff ticket/NN-slug`，解冲突，复跑 Seam A / typecheck / build / Seam B（`PLAYWRIGHT_CHANNEL=chrome`）；不得 push。
4. 编排者 `gh issue comment <NN>` + `gh issue close <NN>` → 下一个 frontier。
5. 全部完成后：集成分支跑 `/code-review`，修复；清理 worktree（`git worktree remove` + `git worktree prune`）；按需 `/pr` 或合入 `main`。

串行执行（所有 worktree 共用 MySQL 测试库与 E2E 端口，避免冲突）。

## 环境与命令

- **Node 22.19+**（Egg 4 要求 `>=22.18`，package.json engines）；若默认 node 是旧版：`export PATH="<node22安装路径>:$PATH"`（旧机为 `/d/nvm/v22.19.0`）或 `nvm use 22.x`。换终端不保留 export。
- pnpm；**MySQL**（默认 127.0.0.1:3306 root/123456，env `MYSQL_HOST/PORT/USER/PASSWORD/DATABASE` 可覆盖）；开发库 `LingCraft-OA`（utf8mb4，须存在；空库启动自动建表 + 种子 admin/123456、部门「总部」、13 个内置菜单）；测试库 `LingCraft-OA-test`（测试自动建/清，勿动其他库）。
- 可选配置：`VITE_TIANDITU_KEY`（或浏览器 `localStorage.lingcraft_tdt_key`）为 `FcTdtMapPicker` 提供天地图 Key；未配置时该组件显示禁用占位，不阻塞其它组件与测试。
- **Chrome** + `PLAYWRIGHT_CHANNEL=chrome`（Playwright 自带 Chromium 未安装/下载不通）；E2E 端口 7101/4273，dev 端口 7001/5173（被占用时 Vite 自动递增）；访问用 `127.0.0.1`（`localhost` 的 IPv6 可能被占）。
- `gh` CLI 用于读/关 issue；github.com 直连不通时走代理 `http://127.0.0.1:7890`（`git -c http.proxy=http://127.0.0.1:7890 push`；`gh` 加 `HTTPS_PROXY`）；`api.github.com` 可直连。
- 常用命令：`pnpm install`；`pnpm dev`（admin/123456）；`pnpm test:server`（Seam A：Vitest + 真实 MySQL 测试库）；`PLAYWRIGHT_CHANNEL=chrome pnpm test:e2e`（Seam B）；`pnpm typecheck`；`pnpm build`；`pnpm reset:test-db`。

## 已落地约定（后续维护会用到）

- 内置 13 菜单（`app-manage`、`user-manage`、`org-manage`、`role-manage`、`profile`、`form-design`、`view-design`、`flow-design`、`dashboard-design`、`flow-center`（工作台，原流程中心，启动仅迁移旧默认名）、`file-manage`、`settings`、`recycle-bin`（#55 新增，sort=140））：`content_type='builtin'` + 稳定 `code`，不可删除；业务内容类型 `external | form | view | dashboard`。v3 移除「按钮管理」（`button-manage`，启动清理残留）；form/view 菜单保存时仍生成 v1 兼容默认按钮：form → `menu:<id>:submit`；view → `menu:<id>:add|edit|delete`；dashboard 不生成默认按钮；菜单保存不再生成/接受菜单按钮配置（旧 `buttonConfigs` 被忽略），启动为既有业务菜单迁移默认配置。
- 权限：`perm` 模块 `PermissionService`；`/api/auth/me`（及登录）返回 `menuIds`/`menuCodes`/`buttonCodes`（按钮权限码并集按 v3 按钮模型生成：标准按钮/固定按钮 `menu:<menuId>:<动作键>`、内联自定义按钮 `menu:<menuId>:custom:<按钮键>`，兼容旧自定义按钮定义 code 与 v1 遗留 `menu:<menuId>:<action>`）；系统管理 API 按菜单 code 做 403（user-manage / org-manage / role-manage / app-manage / form-design / view-design / flow-design / dashboard-design / file-manage / recycle-bin 等）；`GET /api/buttons/catalog` 仅需登录（按钮定义只读目录）；业务记录写接口（新增/更新/删除）必须携带请求头 `X-Menu-Id`：表单菜单入口（目标为该表单）需该菜单权限，视图菜单入口（视图数据源为该表单）还需对应按钮权限码 `menu:<menuId>:add|edit|delete`，入口不匹配/缺失 403；流程「提交审批」需 `X-Menu-Id` 对应 `menu:<menuId>:submit` 按钮权限（普通用户缺失 403）；个人中心读取资料与头像接口仅需登录且只能操作本人（菜单图标仍由 `/api/menus/mine` 过滤）；`PUT /api/profile` / `PUT /api/profile/password` 按内置应用固定按钮校验 `menu:<profileMenuId>:saveProfile` / `menu:<profileMenuId>:changePassword`（仅按钮码、不要求菜单权限，缺失 403，admin 绕过）；admin 超管绕过。
- 表单（#8/#9/#10，v2 #32/#33/#40/#41/#42）：`/api/forms` + `/api/forms/:id/records`；字段类型白名单见 `server/app/module/form/lib/schema.ts` 的 `FIELD_TYPES`（v1 基础 + v2 `password`/`rate`/`slider`/`colorPicker`/`time`/`dateRange`/`timeRange`/`cascader`/`transfer`/`tree`/`treeSelect`/`upload`/`richText`/`signaturePad`/`hidden`/`subform`/`mention`/`segmented`/`autoId`/`city`/`tdtMap`/`dataTable`/`vxeTable`/`dataSelect`/`tableForm`/`tableFormPro`/`nestedTableForm`/`nestedSubTableForm`/`infiniteTableForm`）；布局节点含 `field/group/grid/tabs/button` 及 v2 `collapse/table/space/steps/dialog/drawer/value/flex/flex2/cell/inlineForm/chart/mermaid/approvalRecord` 与辅助/展示节点（详见 README 与 `docs/agents/form-create-parity.md`）；受控 DDL（ADR-0002：可加列/改类型、不可删列、软删表单不 DROP 表）；`hidden` 隐藏/停用；运行时用自研 Element Plus 渲染器（与 form-create renderer 的等价偏差）；`serial_counter` 表生成流水号；`/api/form-options/{users,depts,roles,records/:formId}`（其中 `/users` 同时返回扁平 `users` 与按部门分组的树形 `userTree`）；v2 增加草稿/合并提交/流程绑定/子表单/隐藏域带出/审批记录/按钮配置（#32）、校验/样式/props/联动/公式/事件与表单配置、JSON 导入导出（#33）、用户脚本执行器/动作 API（#30）、Pro 组件与图表/展示节点（#40–#42）。
- 视图（#11/#12/#35）：`/api/views`（`view-design` 权限）+ `GET /api/views/:id/data`（分页 + 结构化筛选，白名单 + 参数化 SQL）；数据源 `single | join | api`；菜单 type=view + 目标校验 + 默认按钮；前端视图设计器/运行时；`GET /api/forms/:id` 对表单/视图菜单持有者及工作台（`flow-center`）菜单持有者（工作台/待办浮窗记录只读详情页按表单定义渲染）放行。视图增强（#35）：`joins` 显式关联（`[{ alias, formId, leftField, rightField }]`，LEFT JOIN，非法 400；空数组回退旧关系字段自动 JOIN，别名寻址 `alias.field`/`relation.target`）；列与筛选白名单含业务组件派生显示字段（`<列名>Name/Names/Title`）与系统字段（id/createdAt/updatedAt/createdBy/updatedBy/flowStatus/flowInstanceId）；搜索控件 `input|number|select|multiSelect|date|datetime|switch|user|dept|relation` 按字段组件默认映射；`selectionMode: none|single|multi`（默认 multi）；视图 `buttons` 配置（v3：标准按钮固定 8 个 新增/编辑/删除/查看/导入/导出/导入模板/批量删除，新建默认带入前 4 个；内联自定义按钮 `{ action:null, key, label, icon, position, visible, sort, events:{click} }` 随视图保存）与统一运行时按钮 `GET /api/views/:id/buttons?menuId=`（标准按钮有效码 `menu:<menuId>:<action>`，内联自定义按钮 `menu:<menuId>:custom:<按钮键>`，兼容旧配置/旧菜单配置；admin 返回全部）；视图按钮配置同步 `sys_menu_button`（ownerType=view）供角色树聚合授权；「查看」行操作经 `openFormTab(readOnly)` 只读打开表单子标签。
- 流程（#13–#16 + #31/#36，v1/v2 历史模型；v3 由 ADR-0013 与 #63/#64 取代：节点仅 `start|approval|end`、出线 `button:{name,icon?}` + `cc`、旧定义拒存 `legacy/legacyMessage`、在途实例按快照走完）：节点 `start | approval | cc | condition | end`；审批人 `user | role | deptLeader | initiatorSelect`；抄送人 `user | role`；多人审批方式 `multiMode: or（或签，默认）| and（会签）`（输入兼容旧别名 `any`/`all`/`users` 并规范化为规范值）；条件运算符与视图/看板/组件联动共用 `server/app/lib/condition_value.ts` 的 15 种统一语义与字段类型白名单；退回线 `type: 'return'`；审批节点出线与退回线可绑定按钮目录中的按钮形成人工分支（#36，`edges[].button`，多出线必须绑定按钮，单出线默认「同意」/退回默认「驳回」）；提交/同意/驳回/转交/撤回使用原子条件更新（CAS）保证并发幂等；业务表系统列 `flow_status`（默认 `none`）/`flow_instance_id`；元数据表 `flow_def`/`flow_instance`/`flow_task`/`flow_approval_record`/`flow_route`/`flow_cc_record`。
- 看板（#17 + #37）：`dashboard_def` + `/api/dashboards(/preview|/:id/data)`（`dashboard-design` 权限；看板菜单持有者可读 `GET /:id` 与 `/:id/data`），`echarts` + `grid-layout-plus`；#37 扩展为 13 种图表（`metric/bar/line/pie/area/stripe/funnel/gauge/radar/scatter/custom/card/mermaid`），数据卡片支持 1-4 个独立指标、可选趋势与环比，图表样式 `style: { showLegend, showLabel, smooth, doughnut }`，复用表单侧共享图表/Mermaid 适配器。
- 角色/用户（#5/#6）：sys_role / sys_user_role / sys_role_menu / sys_role_button；被用户引用的角色不可删（400）；删菜单/按钮/角色/用户级联清理授权关系；`/api/menus/mine` 按菜单权限过滤。
- 按钮与脚本（v3，ADR-0011 取代 ADR-0009；#47/#48/#61/#62/#66）：标准按钮为代码常量（16 个 `action:*` 启动幂等种子）+ 内置应用固定按钮目录（`fixed_buttons.ts`，11 个 `app:*` 专属定义，启动同步为 `ownerType=menu` 配置、不可增删改、升级自动授予）；视图/表单内联自定义按钮随宿主保存并在 `sys_button` 写入内部定义行（`custom:view|form:*`）+ `sys_menu_button` 配置行（`ownerType=view|form`）供角色授权树聚合；`/api/buttons/catalog` 仅作按钮定义只读目录（旧列表/管理接口移除）；启动清理无引用的旧自定义按钮定义（#66）；事件/按钮脚本统一 `$FNX:` 函数（按钮 `function onClick($inject)`、`$inject={api,ctx}`；表单事件 `$inject` 另含 `self`/`args`），后端仅函数形式与语法校验、不执行。
- 文件与设置（#23/#21/#24，ADR-0007）：`sys_file`/`sys_file_folder` + 本地磁盘 UUID 存储，`/files/<uuid>` 免登录直链（软删即 404），`POST /api/files/upload`（`source=system|business|file`）；`sys_user_setting` 存用户偏好（`GET/PUT /api/settings`：`theme`、`desktopPrefs`、`todoWidgetEnabled`），前端 localStorage 缓存避免闪烁；待办浮窗复用 `GET /api/flow-center/todo`，需 `flow-center` 菜单权限且设置开启。
- 窗口与标签页（#22）：新窗口默认 1000×600，宽高/最大化/已打开窗口集合按用户持久化 localStorage（`lingcraft_oa_desktop_<userId>`），x/y 仅会话级 sessionStorage；窗口内容区标签栏（根标签 + 可关闭子标签，保存/提交成功后子标签自动关闭并刷新父列表）。
- 视觉主题「玄岩 · 哑光控制台」+ 双主题（#18/#21，ADR-0006）：`web/src/styles/desktop.css` 的 `html.dark`/`html:not(.dark)` 各一套 `--desktop-*` 与 `--lc-*` 令牌，`console.css` 两套 `--el-*` 映射；画布 JS 调色板经 `theme-tokens.ts` 的 `cssToken()` 读取并随主题切换重绘；不使用 `backdrop-filter`/玻璃效果；`vxeTable` 沿用默认样式未深度重皮肤（已知取舍）。

## 已知坑/注意

- 子代理轮次上限 **300**（本环境实测；历史上记录过 150，已过时）。预算、检查点（首片提交 / 约 200 轮前跑一次验证 / 预留收尾轮次）、拆票（>80–100 轮或跨多领域大票）与「续做实施子代理」规则统一见 `docs/agents/orchestration-playbook.md` §2 与 §8；本轮 #62 实施子代理触达 300 轮上限被截断（留 1 个未提交文件、未验证），按 §8.2 起续做子代理收尾成功。prompt 必须要求「每个纵向切片变绿就 commit」+ token 纪律（只跑相关测试文件；全量 Seam A / typecheck / build / Seam B 只收尾各跑一次；输出 `| tail -30`；不读整份 issue #1；不做整仓 grep）。合并阶段若卡在 E2E → 先分类（测试适配 vs 产品 bug）再动手，避免耗尽预算。
- E2E/测试偶发：Seam A 高负载下偶发 `HookTimeoutError: Hook timed out in 60000ms`（Egg 启动慢）→ 单独重跑该文件即过（非产品 bug）；`roles.spec.ts` 曾有一次点击未生效 flake（复跑通过）。
- 新增 tegg 模块后 `server/.egg` 缓存不失效：`pretest` 已清；E2E 前 `pnpm --dir server run clean`。
- `pnpm install --frozen-lockfile` 若报 `ERR_PNPM_IGNORED_BUILDS`（core-js-pure）→ 已在 `pnpm-workspace.yaml` 的 allowBuilds 配 `core-js-pure: false`。
- 改版后 `form.spec.ts` 的设计器调色板用点击添加（`clickPaletteItem`）而非鼠标拖拽（任务栏改版后窗口变高、拖拽落点不稳）；`form-business.spec.ts` 仍用自带拖拽 helper；票 #77 起选人/选角色/选部门统一为全局弹窗家族：运行时用户选择/发起人自选、流程审批人/抄送人/转交、视图搜索 user 控件均为 `UserPickerTrigger`（触发器+已选标签→点开表格化 `UserPickerDialog`，`RemoteUserSelect` 内联下拉已退役删除），流程审批/抄送角色为 `RolePickerTrigger`→`RolePickerDialog`；E2E 共享 helper 仍为 `pickRemoteUserSelect` / `pickRemoteUserDialogOptions`（点触发器→弹窗内搜索姓名→点 `.picker-option-name` 行→确定）；表单 `lcDeptSelect` 字段与视图搜索 dept 控件仍为 `el-tree-select`（点击 `.el-tree-node__content`，切换弹层前先等前一个弹层收起），弹窗选择器字段 deptPicker/rolePicker/userPicker 走对应 Dialog。
- 若本机有 `pnpm dev` 在跑（7001/5173），测试仍用 7101/4273 与测试库，互不影响；合并/清理前留意不要杀掉用户进程。
- 外链嵌入的跨域检测限制见 README「已知限制」。
- v2 前端依赖（`vxe-table`/`vxe-pc-ui`、`china-area-data`、`mermaid`、`marked`、`dompurify`、`qrcode`、`jsbarcode`）已写入 `web/package.json` 与 `pnpm-lock.yaml`；改依赖后需重新 `pnpm install --frozen-lockfile`。
- 设计器调色板/E2E：`form.spec.ts` 的调色板断言已随新分组更新；Pro/图表/展示组件 E2E 见 `e2e/tests/form-pro-components.spec.ts`、`form-charts.spec.ts`、`form-display-components.spec.ts`；`FcTdtMapPicker` 仅 E2E 覆盖无 Key 占位（有 Key 路径未实测）。
- 文档（`*.md`）被 `.prettierignore` 排除，`pnpm format:check` 不检查 Markdown；改文档时以代码为准，并保持 README/差异清单/implementation-status 同步。

## 在新电脑继续

```bash
git clone https://github.com/xiegaojun/LingCraft-OA.git
cd LingCraft-OA && git checkout feat/lingcraft-oa-v1
pnpm install
pnpm dev   # 127.0.0.1:5173（被占用会递增），admin / 123456
```

v1 全部票（#2–#18）与 v2 全部票（#20–#39，含 #34 拆分票 #40–#42）均已完成；后续维护/增强请从新 issue 出发。

- #139 写回基座：属性面板即时写回与 JSON 模块降级，合并提交 `0c3a3fc9f5df811145b0d612cf340fba7d196659`

- #145 联动编辑器可靠写回，合并提交 `db175a46975daaa086d28c1da55d0f85eec2d09d`

- #146 默认规则合法：媒体与关联表单，合并提交 `de3cc4fc3b705294a6e6e964ab486241e6ccc780`

- #140 表单事件持久化，合并提交 `e98d1961772ad3c23e60b00cd0eabafe6e595883`

- #141 默认规则合法：级联与容器，合并提交 `fd37269643dffd4e2dc6831546e62177f076e4ed`

- #142 运行时默认值注入，合并提交 `9f1de1219c4c401493ca6fbe650898b3fd11befa`

- #143 展示组件运行时修复，合并提交 `22000cd791bd0e394b5a16609e1582aadf76234a`

- #144 富文本运行时对齐，合并提交 `7a8834b9085934b869c5126b81e25f5252f47064`

- #147 回归验证与交付收尾，合并提交 `1f97903657e273caca9a7962b0626a4d169e88e0`

- #150 S2 面板箭头命中区放大，合并提交 `d94f79592b1a962b5501b2d6daf76e474d9f1403`

- #151 S3 运行时空容器占位，合并提交 `d03808d7e4be41b06235958e8601530df92c1f3e`

- #152 S4 VXE 深色主题，合并提交 `0562cbb7d3c17489beeb62eff05df441c508f805`

- #153 体验批次回归与交付收尾，合并提交 `646b8f7e5d1d2cbf73cab9f21bc9742ad17ad74a`
